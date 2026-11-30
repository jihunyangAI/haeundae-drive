import { levelOf } from './network.js';

// Lane-level street network: every lane of every street, how lanes connect across each junction, who
// has priority there, and the signal programme of the junctions that have lights. Traffic and
// pedestrians read this; the road paint and signal heads are drawn from it. No rendering in here, so
// tools/check-lanes.mjs can run it under Node.
//
// Frame: +x east, +z south. "Right" of a direction (ux, uz) is (-uz, ux).

// Lanes stop this far short of the crossing street's edge: room for a stop line and a zebra crossing
// where a through street is involved, less where two side streets meet.
const clearOf = junction => (junction.roads.some(r => SIGNALISED.test(r.k)) ? 6 : 3.5);
const MIN_STRETCH = 6;                 // a stretch between two junctions shorter than this is part of the junction
const MAX_ARMS = 6;                    // a knot of junctions with more arms than this is not treated as one junction
const SIGNALISED = /^(trunk|primary|secondary|tertiary)$/;
const RANK = { trunk: 6, primary: 5, secondary: 4, tertiary: 3, unclassified: 2, residential: 2, living_street: 1 };
const rankOf = road => (RANK[road.k.replace(/_link$/, '')] ?? 1) - (road.k.endsWith('_link') ? 0.5 : 0);
const deg = a => a * 180 / Math.PI;

// Signal timing, seconds.
const T = { left: 11, amber: 3, allRed: 1.5, major: 24, minor: 16, flash: 7 };

// Lanes per direction: [along the street's points, against them].
export function laneSplit(road) {
  if (road.ow) return [road.ln, 0];
  if (road.ln === 1) return [1, 1];              // one shared lane: the two directions squeeze past each other
  return [Math.ceil(road.ln / 2), Math.floor(road.ln / 2)];
}
// Sideways offset of a lane's middle from the street's centre line, positive to the right of its points.
// index 0 is the lane nearest the centre line (or the leftmost lane of a one-way street).
export function laneOffset(road, dir, index) {
  const [, back] = laneSplit(road), laneW = (road.w - 1) / road.ln;
  if (!road.ow && road.ln === 1) return dir * Math.min(1.15, road.w / 2 - 0.85);     // a little over the edge line: just room for two cars to squeeze past
  return (back + dir * (index + 0.5) - road.ln / 2) * laneW;
}

function offsetLine(p, o) {            // p: flat [x, z, ...]; returns [[x, z], ...] moved o metres to the right
  const n = p.length / 2, out = [];
  // the way each stretch runs (one of no length takes its neighbour's)
  const dir = [];
  for (let i = 0; i < n - 1; i++) { const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1], l = Math.hypot(dx, dz); dir.push(l > 1e-6 ? [dx / l, dz / l] : null); }
  for (let i = 1; i < dir.length; i++) dir[i] ||= dir[i - 1];
  for (let i = dir.length - 2; i >= 0; i--) dir[i] ||= dir[i + 1];
  for (let i = 0; i < n; i++) {
    const u = dir[Math.max(0, i - 1)] || [0, 1], v = dir[Math.min(dir.length - 1, i)] || u;
    // At a bend the line goes through the point that lies o metres from both stretches meeting there: out along
    // the line that halves the angle between them, and the further the sharper the bend. (Halving the angle, not
    // the line from the point before to the point after: with one stretch long and the other short that leans to
    // the long one, and at a square corner the two lanes of a narrow street were drawn into each other.)
    let tx = u[0] + v[0], tz = u[1] + v[1];
    const tl = Math.hypot(tx, tz);
    if (tl < 0.2) { tx = v[0]; tz = v[1]; } else { tx /= tl; tz /= tl; }       // (doubling straight back: no such point)
    const mitre = tl < 0.2 ? 1 : Math.min(2, 1 / Math.max(0.5, tx * u[0] + tz * u[1]));
    out.push([p[i * 2] - tz * o * mitre, p[i * 2 + 1] + tx * o * mitre]);
  }
  return out;
}
const lengthOf = pts => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
const unit = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
// Do two paths come closer than `room` metres anywhere - so that cars on them could touch?
function tooClose(a, b, room) {
  if (crosses(a, b)) return true;
  const near = (p, q) => {
    for (const [px, pz] of p) {
      for (let j = 1; j < q.length; j++) {
        const [x1, z1] = q[j - 1], dx = q[j][0] - x1, dz = q[j][1] - z1, len2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / len2));
        if (Math.hypot(px - x1 - dx * t, pz - z1 - dz * t) < room) return true;
      }
    }
    return false;
  };
  return near(a, b) || near(b, a);
}
function crosses(a, b) {               // do two polylines cross?
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const [x1, z1] = a[i - 1], [x2, z2] = a[i], [x3, z3] = b[j - 1], [x4, z4] = b[j];
      const d = (x2 - x1) * (z4 - z3) - (z2 - z1) * (x4 - x3);
      if (Math.abs(d) < 1e-9) continue;
      const t = ((x3 - x1) * (z4 - z3) - (z3 - z1) * (x4 - x3)) / d, u = ((x3 - x1) * (z2 - z1) - (z3 - z1) * (x2 - x1)) / d;
      if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) return true;
    }
  }
  return false;
}

// net: the result of analyseStreets(map). Adds `links` to every street and returns the graph.
export function buildLaneGraph(map, net) {
  // ---- points where stretches end: junctions, joints between two streets, dead ends
  const nodes = new Map();
  const nodeAt = (x, z) => {
    const key = `${x},${z}`;
    if (!nodes.has(key)) nodes.set(key, { id: nodes.size, x, z, ends: [], parent: null });
    return nodes.get(key);
  };
  const links = [];
  // Where the expressway goes from three lanes to two (or the other way) at the join of two stretches,
  // the lanes need room to close in: both stretches stop short of the join, and the lines across it are long.
  const endsAt = new Map(), TAPER = 16, STEP = 8;
  for (const st of net.streets) {
    const p = st.road.p;
    for (const key of [`${p[0]},${p[1]}`, `${p.at(-2)},${p.at(-1)}`]) { if (!endsAt.has(key)) endsAt.set(key, []); endsAt.get(key).push(st); }
  }
  const taper = (st, x, z) => (st.road.dk && (endsAt.get(`${x},${z}`) || []).some(o => o !== st && o.road.dk && o.road.ln !== st.road.ln) ? TAPER : 0);
  for (const st of net.streets) {
    const p = st.road.p, stops = [{ s: 0, node: nodeAt(p[0], p[1]), pad: taper(st, p[0], p[1]), clear: 0 }];
    for (const c of [...st.cuts].sort((a, b) => a.s - b.s)) {
      const stop = { s: c.s, node: nodeAt(c.junction.x, c.junction.z), pad: c.half + clearOf(c.junction), clear: clearOf(c.junction) };
      if (c.s < 0.01) stops[0] = stop; else stops.push(stop);
    }
    const last = { s: st.len, node: nodeAt(p.at(-2), p.at(-1)), pad: taper(st, p.at(-2), p.at(-1)), clear: 0 };
    if (st.len - stops.at(-1).s > 0.01) stops.push(last);
    st.links = [];
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1], b = stops[i], s0 = a.s + a.pad, s1 = b.s - b.pad;
      const link = { id: links.length, st, road: st.road, a: a.node, b: b.node, s0, s1, internal: s1 - s0 < MIN_STRETCH, short: false, sa: a.s, sb: b.s, lanes: [], ends: [null, null], pads: [a.pad, b.pad], clear: [a.clear, b.clear] };
      links.push(link);
      st.links.push(link);
      a.node.ends.push({ link, end: 0 });
      b.node.ends.push({ link, end: 1 });
    }
  }

  // Streets that leave a point at a narrow angle run side by side for a while; their lanes start only
  // where the two carriageways have come apart.
  const trim = l => { l.s0 = l.sa + l.pads[0]; l.s1 = l.sb - l.pads[1]; l.internal = l.s1 - l.s0 < MIN_STRETCH; };
  const outward = ({ link, end }) => {
    // (the decks of the expressway part at a finer angle and over a longer way: their direction is taken further out)
    const out = link.road.dk ? 40 : 8;
    const here = link.st.at(end ? link.sb : link.sa), on = link.st.at(end ? link.sb - out : link.sa + out), dx = on.x - here.x, dz = on.z - here.z, len = Math.hypot(dx, dz) || 1;
    return [dx / len, dz / len];
  };
  for (const node of nodes.values()) {
    if (node.ends.length < 2) continue;
    const dirs = node.ends.map(outward);
    if (node.ends.length === 2) {
      // one street running on into another round a corner: the lanes stop short of the corner and a bend joins them
      const [a, b] = node.ends;
      if (dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1] > -0.86) {
        a.link.pads[a.end] = Math.max(a.link.pads[a.end], b.link.road.w / 2 + 1);
        b.link.pads[b.end] = Math.max(b.link.pads[b.end], a.link.road.w / 2 + 1);
      }
      // (and where a street goes on with more lanes or fewer, the lanes need a little way to close in or open out,
      // as on the expressway: drawn end to end, the lane that ends stepped sideways into its neighbour within two
      // metres, through whoever was alongside)
      if (a.link.road.ln !== b.link.road.ln && !a.link.road.dk && !b.link.road.dk) {
        for (const e of [a, b]) {
          // (never so much that the stretch is left too short to be a lane at all)
          const l = e.link, room = l.sb - l.sa - l.pads[1 - e.end] - MIN_STRETCH - 2, step = Math.min(STEP, (l.sb - l.sa) * 0.3, room);
          if (step > l.pads[e.end]) { l.pads[e.end] = step; (l.stepped ||= [])[e.end] = true; }
        }
      }
      continue;
    }
    node.ends.forEach((e, i) => {
      node.ends.forEach((o, k) => {
        const angle = Math.acos(Math.max(-1, Math.min(1, dirs[i][0] * dirs[k][0] + dirs[i][1] * dirs[k][1])));
        if (k !== i && angle < 1.3) e.link.pads[e.end] = Math.max(e.link.pads[e.end], Math.min(e.link.road.dk ? 90 : 45, (e.link.road.w + o.link.road.w) / 4 / Math.sin(Math.max(angle, e.link.road.dk ? 0.05 : 0.1) / 2) + 1));
      });
    });
  }
  links.forEach(trim);

  // ---- junctions: nodes joined by stretches too short to drive on count as one
  const find = n => { while (n.parent) n = n.parent; return n; };
  const join = () => { for (const n of nodes.values()) n.parent = null; for (const l of links) if (l.internal && !l.short) { const a = find(l.a), b = find(l.b); if (a !== b) a.parent = b; } };
  join();
  // A street that simply ends at such a group of points ends at the junction too: its lanes stop short like the others'.
  {
    const arms = new Map(), pad = new Map();
    for (const l of links) {
      for (const [end, n] of [l.a, l.b].entries()) {
        const root = find(n);
        if (!l.internal) arms.set(root, (arms.get(root) || 0) + 1);
        pad.set(root, Math.max(pad.get(root) || 0, l.pads[end]));
      }
    }
    for (const l of links) {
      for (const [end, n] of [l.a, l.b].entries()) {
        const root = find(n);
        if ((l.pads[end] === 0 || l.stepped?.[end]) && arms.get(root) >= 3) { l.pads[end] = Math.max(l.pads[end], pad.get(root) || 5); l.clear[end] = 3.5; }       // (stepped: given only the little way for lanes to close in, above)
      }
      trim(l);
    }
    join();
  }
  // Where many streets meet in a tangle the result would be one junction with a dozen arms. There the
  // short stretches are kept as (short) lanes instead, each meeting point a small junction of its own,
  // without signals or paint.
  const armCount = new Map();
  // (counted by streets: the two carriageways of a divided road are one street, though they come as two stretches.
  // Two divided roads crossing - four meeting points a few metres apart, eight stretches - is an ordinary crossroads,
  // and left as four little junctions each with lights of its own it locked solid.)
  // (not where a stretch long enough to be a street leaves the group and comes back into it: as one junction that
  // would be a way out leading straight in again, and there the stretches are counted one by one as before)
  const round = new Set();
  for (const l of links) if (!l.internal && l.s1 - l.s0 >= 15 && find(l.a) === find(l.b)) round.add(find(l.a));
  for (const l of links) if (!l.internal) for (const n of [l.a, l.b]) armCount.set(find(n), (armCount.get(find(n)) || 0) + (l.road.ow && !round.has(find(n)) ? 0.5 : 1));
  const knots = new Set([...armCount].filter(([, n]) => n > MAX_ARMS).map(([root]) => root));
  // (a stretch long enough to drive on, but with both its ends at points of one group that makes a single
  // junction, lies inside that junction all the same: as a lane of its own it would be a place to pull up in the
  // middle of the crossing, at lights that have just let the car in, and one that leads round into itself)
  // (only a short one: a street that goes round and comes back to the same junction is a street)
  for (const l of links) if (!l.internal && l.s1 - l.s0 < 15 && find(l.a) === find(l.b) && !knots.has(find(l.a))) l.internal = true;
  for (const l of links) {
    if (!l.internal || !knots.has(find(l.a)) || l.sb - l.sa < 4) continue;
    const inset = Math.min(3, (l.sb - l.sa) * 0.3);
    Object.assign(l, { short: true, s0: l.sa + inset, s1: l.sb - inset });
  }
  const knotted = new Set([...nodes.values()].filter(n => knots.has(find(n))));
  join();
  const byRoot = new Map(), junctions = [];
  for (const node of nodes.values()) {
    const root = find(node);
    if (!byRoot.has(root)) {
      const j = { id: junctions.length, nodes: [], arms: [], moves: [], x: 0, z: 0, control: 'none', signal: null, knot: knotted.has(node) };
      byRoot.set(root, j);
      junctions.push(j);
    }
    byRoot.get(root).nodes.push(node);
  }

  // ---- lanes
  const lanes = [];
  for (const link of links) {
    if (link.internal && !link.short) continue;
    const road = link.road, counts = laneSplit(road), line = link.st.slice(link.s0, link.s1);
    [1, -1].forEach((dir, d) => {
      for (let index = 0; index < counts[d]; index++) {
        const o = laneOffset(road, dir, index), pts = offsetLine(line, o);
        if (dir < 0) pts.reverse();
        const lane = { id: lanes.length, link, road, level: levelOf(road), dir, index, count: counts[d], o, pts, len: lengthOf(pts), out: [], into: [], from: null, to: null };
        lanes.push(lane);
        link.lanes.push(lane);
      }
    });
  }
  // an arm is one street stretch arriving at a junction: the lanes coming in and the lanes going out
  for (const [root, j] of byRoot) {
    for (const node of j.nodes) {
      j.x += node.x / j.nodes.length;
      j.z += node.z / j.nodes.length;
      for (const { link, end } of node.ends) {
        if (link.internal && !link.short) continue;
        const towards = end === 1 ? 1 : -1;        // the lane direction that runs into this junction
        const arm = {
          id: j.arms.length, junction: j, node, link, end, road: link.road, rank: rankOf(link.road),
          entries: link.lanes.filter(l => l.dir === towards).sort((a, b) => a.index - b.index),
          exits: link.lanes.filter(l => l.dir === -towards).sort((a, b) => a.index - b.index),
          s: end === 1 ? link.s1 : link.s0, crossing: null, give: 'none', axis: 0,
        };
        const f = link.st.at(arm.s);
        arm.dir = [f.ux * towards, f.uz * towards];           // direction of travel into the junction
        arm.x = f.x;
        arm.z = f.z;
        for (const l of arm.entries) l.to = arm;
        for (const l of arm.exits) l.from = arm;
        link.ends[end] = arm;
        j.arms.push(arm);
      }
    }
    void root;
  }

  // ---- movements across each junction
  const moves = [];
  const curve = (p0, d0, p3, d3, bend) => {
    const d = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    if (d < 0.5) return [p0, p3];
    const k = d * bend, out = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
      out.push([a * p0[0] + b * (p0[0] + d0[0] * k) + c * (p3[0] - d3[0] * k) + e * p3[0], a * p0[1] + b * (p0[1] + d0[1] * k) + c * (p3[1] - d3[1] * k) + e * p3[1]]);
    }
    return out;
  };
  // A junction made of several meeting points joined by short stretches (a knot of slip roads, a wide
  // crossing) can be large, and a curve drawn straight from the lane in to the lane out may leave the
  // carriageway altogether - across a verge, a traffic island, the shore. Where it strays far from the
  // short stretches that actually join the two, the movement follows those instead.
  // how far a point is outside every carriageway (negative: on one)
  const tarmac = new Map(), TILE = 40;
  for (const r of map.roads) {
    if (r.c !== 'drive') continue;
    for (let i = 2; i < r.p.length; i += 2) {
      const seg = [r.p[i - 2], r.p[i - 1], r.p[i], r.p[i + 1], r.w / 2];
      for (let x = Math.floor(Math.min(seg[0], seg[2]) / TILE) - 1; x <= Math.floor(Math.max(seg[0], seg[2]) / TILE) + 1; x++) {
        for (let z = Math.floor(Math.min(seg[1], seg[3]) / TILE) - 1; z <= Math.floor(Math.max(seg[1], seg[3]) / TILE) + 1; z++) {
          const key = x * 8192 + z;
          if (!tarmac.has(key)) tarmac.set(key, []);
          tarmac.get(key).push(seg);
        }
      }
    }
  }
  const offRoad = (x, z) => {
    let best = Infinity;
    for (const s of tarmac.get(Math.floor(x / TILE) * 8192 + Math.floor(z / TILE)) || []) {
      const dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - s[0]) * dx + (z - s[1]) * dz) / l2));
      best = Math.min(best, Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t) - s[4]);
    }
    return best;
  };
  const inside = new Map();          // junction -> [[node, node, centre line]] of the stretches inside it
  for (const l of links) {
    if (!l.internal || l.short) continue;
    const j = byRoot.get(find(l.a));
    if (!inside.has(j)) inside.set(j, []);
    const flat = l.st.slice(l.sa, l.sb), line = [];
    for (let i = 0; i < flat.length; i += 2) line.push([flat[i], flat[i + 1]]);
    inside.get(j).push([l.a, l.b, line, l.road.ow]);
  }
  const off = (p, line) => {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
      best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t));
    }
    return best;
  };
  // Can one get from the point one street comes in at to the point another leaves from? At a junction spread
  // over several points the only way between the two may run against a one-way stretch. That alone bars nothing:
  // a turn across the other carriageway is often drawn so. But two cases of it are no turn at all (see `wrong`
  // below): a hop sideways from one carriageway onto another running beside it, and a turn whose way out begins
  // a long way back on the other side - the curve drawn for that ran back up the road and round on itself, and
  // the car on it stood nose to nose with the first one out.
  const reach = (j, from, goal, any) => {
    const list = inside.get(j) || [], seen = new Set([from]), queue = [from];
    while (queue.length && !seen.has(goal)) {
      const n = queue.shift();
      for (const [a, b, , oneway] of list) {
        if (a === n && !seen.has(b)) { seen.add(b); queue.push(b); }
        if (b === n && (any || !oneway) && !seen.has(a)) { seen.add(a); queue.push(a); }
      }
    }
    return seen.has(goal);
  };
  const against = (j, arm, b) => arm.node !== b.node && reach(j, arm.node, b.node, true) && !reach(j, arm.node, b.node, false);
  const along = (j, arm, to, p0, p3) => {
    const list = inside.get(j), goal = to.from.node;
    if (!list || arm.node === goal) return null;
    // the fewest stretches from the point the arm comes in at to the point the other leaves from (not against a one-way)
    const prev = new Map([[arm.node, null]]), queue = [arm.node];
    while (queue.length && !prev.has(goal)) {
      const n = queue.shift();
      for (const [a, b, line, oneway] of list) {
        if (a === n && !prev.has(b)) { prev.set(b, [n, line]); queue.push(b); }
        if (b === n && !oneway && !prev.has(a)) { prev.set(a, [n, [...line].reverse()]); queue.push(a); }
      }
    }
    if (!prev.has(goal)) return null;
    const mid = [];
    for (let n = goal; prev.get(n); n = prev.get(n)[0]) mid.unshift(...prev.get(n)[1]);
    // from the lane's end, by way of those stretches, to the next lane's start; the corners rounded
    // (only the part of them between the two lanes: the lanes stop well short of the points the stretches run
    // between, and going on to those points and back would put a hairpin at either end)
    const nearest = q => mid.reduce((best, p, i) => (Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(mid[best][0] - q[0], mid[best][1] - q[1]) ? i : best), 0);
    if (!mid.length) return null;
    const first = nearest(p0), last = nearest(p3);
    if (last <= first) return null;
    // (kept to the side of those stretches that the lane lies on, easing over to the side of the lane it runs
    // into: the stretches are the middle of the tarmac, and the two lanes of a street both drawn down the middle
    // would be one lane for as long as they ran together, each car waiting for the one beside it)
    const across = i => { const [ux, uz] = unit(mid[Math.max(0, i - 1)], mid[Math.min(mid.length - 1, i + 1)]); return [-uz, ux]; };
    // (how far to the side of the middle of its own street a lane lies where it meets the junction)
    const aside = (q, a, sign) => {
      const ends = [...a.entries.map(l => l.pts.at(-1)), ...a.exits.map(l => l.pts[0])], cx = ends.reduce((s, e) => s + e[0], 0) / ends.length, cz = ends.reduce((s, e) => s + e[1], 0) / ends.length;
      return ((q[0] - cx) * -a.dir[1] + (q[1] - cz) * a.dir[0]) * sign;
    };
    const d0 = aside(p0, arm, 1), d3 = aside(p3, to.from, -1);
    // (its own side kept over the first part of the way, where the lanes of one street run together)
    const run = [0];
    for (let i = first + 1; i <= last; i++) run.push(run.at(-1) + Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]));
    const between = mid.slice(first, last + 1).map((p, k) => { const n = across(first + k), t = Math.min(1, Math.max(0, (run[k] / (run.at(-1) || 1) - 0.4) / 0.6)), d = d0 + (d3 - d0) * t * t * (3 - 2 * t); return [p[0] + n[0] * d, p[1] + n[1] * d]; });
    let line = [p0, ...between.filter(p => Math.hypot(p[0] - p0[0], p[1] - p0[1]) > 4 && Math.hypot(p[0] - p3[0], p[1] - p3[1]) > 4), p3];
    line = line.filter((p, i) => !i || Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) > 0.5);
    for (let pass = 0; pass < 2 && line.length > 2; pass++) {
      const next = [line[0]];
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      next.push(line.at(-1));
      line = next;
    }
    return line;
  };
  const spares = new Map(), routedMoves = new Set();        // (a move's other path, along the stretches; the moves laid along them)
  const connect = (j, arm, from, to, turn) => {
    const p0 = from.pts.at(-1), p3 = to.pts[0], d0 = unit(from.pts.at(-2), p0), d3 = unit(p3, to.pts[1]);
    let spare = null, routed = false, pts = curve(p0, d0, p3, d3, turn === 'S' ? 0.33 : turn === 'U' ? 0.7 : 0.42);
    if (j.nodes.length > 1 && turn !== 'U' && !globalThis.__straightMoves) {
      const way = along(j, arm, to, p0, p3);
      // (only where the curve really leaves the tarmac: inside a wide junction a curve straight across is
      // as good, and paths drawn along the same few stretches get in each other's way)
      if (way && way.length > 2) { if (pts.some(p => off(p, way) > 3) && pts.some(p => offRoad(p[0], p[1]) > 1.5)) { pts = way; routed = true; } else spare = way; }
    }
    const move = { id: moves.length, junction: j, arm, from, to, turn, pts, len: lengthOf(pts), conflicts: [], wide: [], opposed: false, yields: false, priority: 3 };
    // (a loop drawn beyond the edge of the map for turning round on is the player's: the traffic leaves the map there as before)
    if (to.road.loop && !from.road.loop) move.edge = true;
    if (spare) spares.set(move, spare);
    if (routed) routedMoves.add(move);
    moves.push(move);
    j.moves.push(move);
    from.out.push(move);
    to.into.push(move);
  };
  for (const j of junctions) {
    for (const arm of j.arms) {
      if (!arm.entries.length) continue;
      const n = arm.entries.length;
      // where one can go from here, leftmost first
      const exits = j.arms.filter(b => b !== arm && b.exits.length).map(b => {
        const out = [-b.dir[0], -b.dir[1]], cross = arm.dir[0] * out[1] - arm.dir[1] * out[0], dot = arm.dir[0] * out[0] + arm.dir[1] * out[1];
        const angle = deg(Math.atan2(-cross, dot));         // positive: to the left
        // doubling back onto the other carriageway of the same divided road is not offered; a sharp turn into another street is
        const back = Math.abs(angle) > 155 && arm.road.ow && b.road.ow;
        // (from one carriageway of a street onto the other where the two part - they need not lie quite side by side
        // there - is doubling back as well, if there is another way on: see below)
        const parting = !back && Math.abs(angle) > 135 && arm.road.ow && b.road.ow && !!arm.road.n && arm.road.n === b.road.n;
        return { arm: b, angle, parting, turn: Math.abs(angle) < 40 ? 'S' : back ? 'U' : angle > 0 ? 'L' : 'R' };
      });
      // (the ways back, set aside: taken only where there is no other way on at all - see the dead end below)
      const hooks = exits.filter(e => e.turn === 'U');
      for (let i = exits.length - 1; i >= 0; i--) if (exits[i].turn === 'U') exits.splice(i, 1);
      exits.sort((a, b) => b.angle - a.angle);
      // (at a junction spread over several points the exits of one kind are taken as they lie, seen from here:
      // a slip road that begins away to the right may bear to the left of the street beside it, and lanes dealt
      // out by bearing alone would then cross each other on the way over)
      if (j.nodes.length > 1) {
        const mid = lanes => { const q = lanes.map(l => (lanes === arm.entries ? l.pts.at(-1) : l.pts[0])); return [q.reduce((s, p) => s + p[0], 0) / q.length, q.reduce((s, p) => s + p[1], 0) / q.length]; };
        const here = mid(arm.entries), kind = { L: 0, S: 1, R: 2 };
        for (const e of exits) {
          const p = mid(e.arm.exits), r = [p[0] - here[0], p[1] - here[1]];
          e.seen = deg(Math.atan2(-(arm.dir[0] * r[1] - arm.dir[1] * r[0]), arm.dir[0] * r[0] + arm.dir[1] * r[1]));
          e.far = Math.hypot(r[0], r[1]);
        }
        const wrong = e => against(j, arm, e.arm) && (e.turn === 'S' ? Math.abs(e.seen) > 45 && arm.road.ow && e.arm.road.ow : (e.turn === 'R' ? e.seen > 20 : e.seen < -20) && e.far > 40);
        for (let i = exits.length - 1; i >= 0; i--) if (wrong(exits[i])) exits.splice(i, 1);
        // (a bearing is taken on the same turn of the compass as the heading it goes with)
        for (const e of exits) e.seen = e.angle + ((e.seen - e.angle + 540) % 360) - 180;
        exits.sort((a, b) => kind[a.turn] - kind[b.turn] || b.seen - a.seen);
      }
      // (where the carriageway only ends and its fellow begins, round the end of the island, that is the way on and stays)
      if (exits.some(e => !e.parting)) for (let i = exits.length - 1; i >= 0; i--) if (exits[i].parting) exits.splice(i, 1);
      arm.turns = exits.map(e => e.turn);
      if (!exits.length) {                                  // dead end: turn round, if the street is two-way
        // (where it is the edge of the map that ends it the street goes on, and the traffic with it: a main road's
        // worth of cars all turning round at a line nobody can see only jams the way back. The turn is still drawn,
        // marked `edge`, for the player's car to be shown the way back by - the traffic does not take it)
        const p = arm.road.p, at = (x, z) => Math.hypot(arm.node.x - x, arm.node.z - z) < 0.5;
        const edge = j.arms.length === 1 && !!((arm.road.cut & 1 && at(p[0], p[1])) || (arm.road.cut & 2 && at(p.at(-2), p.at(-1))));
        if (arm.exits.length) for (const from of arm.entries) { connect(j, arm, from, arm.exits[0], 'U'); if (edge) moves.at(-1).edge = true; }
        // (a one-way carriageway that ends by hooking round on to its fellow - a place made for turning back, drawn
        // as such in the map - has that as its way on: left out as doubling back, it was a street with no way out,
        // and whoever missed the turn before it drove to its end and stood there)
        else if (hooks.length) arm.entries.forEach((from, i) => connect(j, arm, from, hooks[0].arm.exits[Math.min(i, hooks[0].arm.exits.length - 1)], 'U'));
        continue;
      }
      // Share the lanes out among the exits in order, straight on counting double: the left lane turns
      // left, the right lane turns right, and lanes in between (and beside them, if few) go straight.
      // (a turning into a side street - an alley off a main road - takes no lane to itself: it is made from the
      // lane on that side, which goes straight on as well. Otherwise two alleys on the left would leave the inside
      // lane of the main road for turning only, and every bus in it bound for an alley. Not where there will be
      // lights: there a lane to wait in for the arrow is what there should be.)
      // (at a junction spread over several points a slip road may count as a street for that: see the lights below)
      const lit = j.arms.filter(a => SIGNALISED.test(j.nodes.length > 1 ? a.road.k.replace('_link', '') : a.road.k)).length >= 3;
      // (an alley leaving almost straight ahead, beside the main road as it carries on, is such a turning too)
      const small = e => e.arm.rank <= 2 && e.arm.rank < arm.rank, on = exits.findIndex(e => e.turn === 'S' && !small(e));
      const side = e => !lit && n > 1 && on >= 0 && small(e);
      // (at a junction spread over several points, where the street carries straight on from the very point it
      // comes in at, another way "straight on" that leaves from a point further over is a slip road off it: it
      // too is made from the lane on its side, and into the lane that lies nearest - both lanes of the street go on)
      // (going on with as many lanes as it came with, that is: a single lane leaving from the same point is itself
      // the turning, and the street is the wider way further over)
      const onward = j.nodes.length > 1 && !arm.road.dk ? exits.findIndex(e => e.turn === 'S' && e.arm.node === arm.node && e.arm.exits.length >= n && !small(e)) : -1;
      const slip = e => n > 1 && onward >= 0 && e.turn === 'S' && e.arm.node !== arm.node && !e.arm.road.dk;
      const weights = exits.map(e => (side(e) || slip(e) ? 0 : e.turn === 'S' ? 2 : 1)), total = weights.reduce((a, b) => a + b, 0);
      let w0 = 0;
      const shares = exits.map((e, k) => {
        const lo = w0 / total, hi = (w0 += weights[k]) / total;
        return slip(e) ? [arm.entries[k < onward ? 0 : n - 1]] : side(e) ? [arm.entries[k < on ? 0 : n - 1]] : arm.entries.filter((_, i) => i / n < hi - 1e-6 && (i + 1) / n > lo + 1e-6);
      });
      // (where another lane can go a different way, no more lanes turn into a street than it has lanes to take them. Two lanes turning left into
      // an alley of one lane only race for its mouth: the turning lane beside wins every time, and a car in the
      // shared lane waits arrow after arrow with everyone going straight on shut in behind it. The lane given up
      // is the one furthest from the turn - if it has another way to go)
      exits.forEach((e, k) => {
        if (e.turn !== 'L' && e.turn !== 'R') return;
        const list = shares[k], m = e.arm.exits.length;
        while (list.length > m) {
          const spare = e.turn === 'L' ? list.at(-1) : list[0];
          if (!shares.some((o, i) => i !== k && o.includes(spare))) break;
          if (e.turn === 'L') list.pop(); else list.shift();
        }
      });
      exits.forEach((e, k) => {
        const users = shares[k], m = e.arm.exits.length;
        users.forEach((from, rank) => {
          let target;
          if (e.turn === 'L') target = Math.min(rank, m - 1);
          else if (e.turn === 'R') target = m - 1 - Math.min(users.length - 1 - rank, m - 1);
          else target = Math.min(m - 1, Math.max(0, from.index - (n - m > 0 && users[0].index > 0 ? users[0].index : 0)));
          // On the expressway roads join at a fine angle, from one side: a lane carries on into the lane that
          // lies nearest ahead of it, so that a ramp runs into the outside lane and not across the carriageway.
          // (not where one road simply runs on into another with as many lanes - on to a bridge: there each lane
          // carries on into its own. Nearest, across the long gap such an end leaves on a bend, was one lane for both.)
          if (e.turn === 'S' && (arm.road.dk || e.arm.road.dk || slip(e)) && !(j.arms.length === 2 && n === m)) {
            const end = from.pts.at(-1);
            let nearest = Infinity;
            e.arm.exits.forEach((lane, i) => { const d = Math.hypot(lane.pts[0][0] - end[0], lane.pts[0][1] - end[1]); if (d < nearest) { nearest = d; target = i; } });
          }
          connect(j, arm, from, e.arm.exits[target], e.turn);
          // (straight on out of a street of one lane into a wider one, a driver takes whichever lane suits where he
          // is going next: all of them are offered. With only the nearest, everyone from the narrow street is fed
          // into one lane - and where that lane must then turn, round a block of one-way streets, into a ring that
          // fills up. Not a slip road, which joins the lane beside it; nor a turning, made into the lane on its side.)
          if (n === 1 && m > 1 && e.turn === 'S' && !arm.road.dk && !e.arm.road.dk && !arm.road.k.endsWith('_link')) e.arm.exits.forEach((lane, i) => { if (i !== target) connect(j, arm, from, lane, e.turn); });
          // (and into a road drawn for the game with `any`: a short one whose lanes lead different ways at its far
          // end - the way up to the bridge from the inside lane only - so that whoever turns in can take the lane he wants)
          else if (m > 1 && e.arm.road.any && e.turn !== 'S') e.arm.exits.forEach((lane, i) => { if (i !== target) connect(j, arm, from, lane, e.turn); });
        });
      });
      // (a curve straight across that cuts through the path of the lane beside it, where that one keeps to the
      // stretches of the junction, is laid along them too - if it is then clear of every lane beside it)
      const mine = j.moves.filter(m => m.arm === arm), beside = (m, pts) => mine.filter(o => o.from !== m.from && o.to !== m.to && tooClose(pts, o.pts, 1.5));
      for (const m of mine) {
        const spare = spares.get(m);
        if (spare && beside(m, m.pts).some(o => routedMoves.has(o)) && !beside(m, spare).length) { m.pts = spare; m.len = lengthOf(spare); routedMoves.add(m); }
      }
    }
    // which movements get in each other's way: they cross, or end in the same lane
    for (let a = 0; a < j.moves.length; a++) {
      for (let b = a + 1; b < j.moves.length; b++) {
        const m = j.moves[a], o = j.moves[b];
        if (m.from === o.from) continue;
        // side by side from one road into different lanes: in each other's way only if the two curves all but touch
        if (m.arm === o.arm && m.to !== o.to) { if (tooClose(m.pts, o.pts, m.arm.road.dk ? 2.4 : 1.5)) { m.conflicts.push(o); o.conflicts.push(m); m.squeeze = o.squeeze = !!m.arm.road.dk; } continue; }   // squeeze: lanes of one road closing in on each other (the expressway dropping a lane)
        // (where two carriageways of the expressway run together their lanes close in on each other at a
        // fine angle, side by side for a long way: there, lines nearer than a car is wide are in each other's way)
        if (m.to === o.to || tooClose(m.pts, o.pts, m.arm.road.dk || o.arm.road.dk ? 2.9 : 1.5)) { m.conflicts.push(o); o.conflicts.push(m); }
        // a bus swings wide of its line: the movements it would brush as well
        if (m.to === o.to || tooClose(m.pts, o.pts, 3.2)) { m.wide.push(o); o.wide.push(m); }
      }
    }
  }

  // ---- who goes first
  for (const j of junctions) {
    const real = j.arms.length >= 3;
    for (const arm of j.arms) arm.crossing = real && !j.knot && !arm.link.short && arm.link.clear[arm.end] >= 3;      // is there a zebra crossing over this arm?
    if (!real) continue;
    // Where many streets meet at one point a lane may run on to its stop line through the path of cars
    // crossing from another street: a car waiting at the line then stands in their way, and they, half
    // across, in its way - neither moves again. Such a lane's waiting place is set back clear of that path.
    // (paths running alongside the lane - the next lane's, the opposite carriageway's - are not in question)
    for (const arm of j.arms) for (const lane of arm.entries) {
      const end = lane.pts.at(-1), [ux, uz] = unit(lane.pts.at(-2), end);
      let back = 0;
      for (const m of j.moves) {
        if (m.arm === arm) continue;
        for (let d = 7; d > back; d -= 0.5) {
          const px = end[0] - ux * d, pz = end[1] - uz * d;
          let hit = false;
          for (let i = 1; i < m.pts.length && !hit; i++) {
            const a = m.pts[i - 1], b = m.pts[i], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2));
            hit = Math.hypot(px - a[0] - dx * t, pz - a[1] - dz * t) < 1.9 && Math.abs(dx * ux + dz * uz) / Math.sqrt(l2) < 0.9;
          }
          if (hit) { back = d; break; }
        }
        // (and where the lane's end lies in the very line of a movement coming the other way - two carriageways
        // drawn into one where they part - as far back as the two run through each other: there the car waiting
        // at the line and the one coming across stand nose to nose, each for the other)
        // (the movement together with the lane it leads into: a street leaving the junction at a fine angle to this
        // one - a slip road drawn out of the same point - runs through this lane's waiting place just the same)
        let reach = 0, nearest = Infinity;
        // (not the other lane of this lane's own street, which is beside it all the way)
        const line = m.to.link === lane.link ? m.pts : m.pts.concat(m.to.pts.slice(1));
        for (let d = 0, clear = 0; d <= 30 && clear < 2; d += 0.5) {
          const px = end[0] - ux * d, pz = end[1] - uz * d;
          let hit = false;
          for (let i = 1; i < line.length && !hit; i++) {
            const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2));
            const off = Math.hypot(px - a[0] - dx * t, pz - a[1] - dz * t);
            hit = off < 2.5 && (dx * ux + dz * uz) / Math.sqrt(l2) < -0.9;                // (2.5: room for two cars to pass)
            if (hit) nearest = Math.min(nearest, off);
          }
          if (hit) { clear = 0; reach = d; } else clear += 0.5;
        }
        // (only where the two really are in one line somewhere: an oncoming lane merely close by is how streets are)
        if (nearest < 1 && reach > back) back = reach;
      }
      lane.setback = back ? Math.min(lane.len - 6, back + 0.5) : 0;
      if (!(lane.setback > 0)) lane.setback = 0;
    }
    // the two arms that make up the main road set the axes: 0 along it, 1 across it
    const main = [...j.arms].sort((a, b) => b.rank - a.rank || b.road.w - a.road.w)[0];
    for (const arm of j.arms) {
      const dot = Math.abs(arm.dir[0] * main.dir[0] + arm.dir[1] * main.dir[1]);
      arm.axis = dot > Math.SQRT1_2 ? 0 : 1;
    }
    const opposite = arm => j.arms.filter(o => o !== arm && o.axis === arm.axis && o.entries.length && o.dir[0] * arm.dir[0] + o.dir[1] * arm.dir[1] < -0.5);
    for (const m of j.moves) m.opposed = m.turn === 'L' && opposite(m.arm).some(o => o.turns.some(t => t !== 'L'));

    // Lights where through streets cross - but not where the plan comes out as a single stage (a road
    // dividing into two carriageways, say), which would only stop traffic for nothing.
    // (and never up on the decks of the expressway, where roads only part and merge)
    // (a meeting of more streets than usual at one point is still one junction, and with every arm made to
    // stop it only locks up: it gets lights like any other. A tangle of several points stays without.)
    // (a street whose only way on is a loop for turning round beyond the edge of the map brings no traffic to wait for)
    // (a crossing spread over several points, with ways across it sixty metres long and more, is no place to
    // feel a way over by give-way rules: there the slip roads count as the streets they belong to)
    const wide = j.nodes.length > 1 && j.moves.some(m => m.len > 60);
    // (never on a roundabout: whoever comes to it gives way to the ring, and the ring runs free)
    const plan = (!j.knot || j.nodes.length === 1) && !j.arms.some(a => a.road.dk || a.road.rb) && j.arms.filter(a => SIGNALISED.test(wide ? a.road.k.replace('_link', '') : a.road.k)).length >= 3 && (!wide || j.arms.filter(a => SIGNALISED.test(a.road.k)).length >= 2) && j.arms.filter(a => a.entries.length && j.moves.some(m => m.arm === a && !m.edge && m.turn !== 'U')).length >= 2 ? programme(j) : null;       // (nor for a street whose only way on is to turn back)
    if (plan && plan.stages.length >= 2) {
      j.control = 'signal';
      j.signal = plan;
      for (const arm of j.arms) if (arm.entries.length) arm.give = 'signal';
    } else {
      j.control = 'priority';
      for (const arm of j.arms) arm.arrow = false;
      // (a slip road does not outrank the street it joins or leaves: where a street carries straight on past
      // it, the street goes first - else all of the street would pull up at a line for the sake of the ramp)
      const street = a => !a.road.k.endsWith('_link');
      const carries = j.arms.some(a => street(a) && a.entries.some(l => l.out.some(m => m.turn === 'S' && street(m.to.from))));
      const weigh = a => (carries && !street(a) ? 0 : a.rank);
      const top = Math.max(...j.arms.map(weigh)), mains = j.arms.filter(a => weigh(a) === top);
      const equal = mains.length === j.arms.length || mains.length > 2;       // no street outranks the others
      // Where a one-way street carries straight on (a roundabout ring, a slip road being joined), it goes first.
      const flows = equal ? j.arms.filter(a => a.road.ow && a.entries.some(l => l.out.some(m => m.turn === 'S' && m.to.road.ow))) : [];
      for (const arm of j.arms) arm.give = flows.length === 1 ? (arm === flows[0] ? 'none' : 'stop') : equal ? 'equal' : weigh(arm) === top ? 'none' : 'stop';
      // Up on the expressway roads only part and join: nobody stops or crawls there. A ramp gives way as it
      // merges ('merge': it waits for a gap only if there is none), and the carriageway runs through.
      if (j.arms.some(a => a.road.dk)) {
        const high = Math.max(...j.arms.map(a => a.rank)), one = j.arms.filter(a => a.rank === high).length === 1;
        for (const arm of j.arms) arm.give = arm.rank === high && one ? 'none' : 'merge';
      }
      for (const m of j.moves) m.priority = m.arm.give === 'stop' ? 1 : m.arm.give === 'equal' || m.arm.give === 'merge' ? 1.5 : m.turn === 'L' ? 2 : 3;
    }
  }

  // The lanes that make up a small roundabout (`lane.ring`): short one-way stretches that lead round into one
  // another.
  const brief = l => !!l.road.ow && l.len < 14;
  for (const start of lanes) {
    if (!brief(start) || start.ring) continue;
    // (round by the short stretches only: back at the start within a dozen of them, it is a ring)
    const trail = [start];
    for (let l = start, n = 0; n < 12; n++) {
      const m = l.out.find(o => brief(o.to) && (o.to === start || !trail.includes(o.to)));
      if (!m) break;
      if (m.to === start) {
        // (`round`: one that runs free, with no lights on it - there the traffic never waits on the ring itself)
        const lit = trail.some(t => t.out.some(o => o.junction.control === 'signal'));
        for (const t of trail) { t.ring = true; t.round = !lit; }
        break;
      }
      trail.push(l = m.to);
    }
  }

  return { nodes: [...nodes.values()], links, lanes, junctions, moves };
}

// The signal programme of a junction: a list of stages, each naming the arms that get the green for
// going straight and right (`through`) and the arms that may turn left (`left`), and the arms people
// may walk across meanwhile. Every stage is followed by amber and a moment of red all round.
function programme(j) {
  const entering = j.arms.filter(a => a.entries.length), movesOf = arm => j.moves.filter(m => m.arm === arm);
  const goes = (m, stage) => stage[m.turn === 'L' ? 'left' : 'through'].includes(m.arm);
  // no two movements from different arms that get in each other's way, unless one of them gives way
  const safe = stage => j.moves.every(m => !goes(m, stage) || m.yields || m.conflicts.every(o => o.arm === m.arm || o.yields || !goes(o, stage)));
  const top = Math.max(...entering.map(a => a.rank));

  // The usual arrangement: the two directions of a street run together, the cross street after them.
  // A multi-lane approach that has to turn left across oncoming traffic gets an arrow first; on small
  // streets the left turn simply gives way.
  let stages = [];
  const axes = [0, 1].map(ax => entering.filter(a => a.axis === ax));
  if (axes.every(list => list.length <= 2)) {
    for (const list of axes) {
      if (!list.length) continue;
      const opposed = list.filter(a => movesOf(a).some(m => m.opposed)), lead = opposed.some(a => a.entries.length >= 2);
      if (lead) stages.push({ through: [], left: opposed, dur: T.left });
      else for (const a of opposed) for (const m of movesOf(a)) if (m.opposed) { m.yields = true; m.priority = 2; }
      stages.push({ through: list, left: lead ? list.filter(a => !opposed.includes(a)) : list, dur: list.some(a => a.rank === top) && top >= 3 ? T.major : T.minor });
    }
    if (!stages.every(safe)) stages = [];
  } else stages = [];
  // A crossing with a street too many, or set askew, does not sort into two axes - yet most of its streets
  // still come in facing each other two by two. Each such pair runs together, as above; an approach with
  // none facing it runs alone. (only where no two movements released together get in each other's way)
  let odd = !stages.length;
  if (!stages.length) {
    for (const m of j.moves) { m.yields = false; m.priority = 3; }
    const facing = a => { let best = null, least = -0.7; for (const o of entering) { const dot = o.dir[0] * a.dir[0] + o.dir[1] * a.dir[1]; if (o !== a && dot < least) { least = dot; best = o; } } return best; };
    const lists = [], seen = new Set();
    for (const a of entering) {
      if (seen.has(a)) continue;
      const o = facing(a), pair = o && !seen.has(o) && facing(o) === a;
      lists.push(pair ? [a, o] : [a]);
      seen.add(a);
      if (pair) seen.add(o);
    }
    if (lists.length >= 2 && lists.length < entering.length) {
      const was = j.moves.map(m => m.opposed);
      for (const list of lists) {
        for (const a of list) for (const m of movesOf(a)) m.opposed = m.turn === 'L' && list.some(o => o !== a && o.turns.some(t => t !== 'L'));
        const opposed = list.filter(a => movesOf(a).some(m => m.opposed)), lead = opposed.some(a => a.entries.length >= 2);
        if (lead) stages.push({ through: [], left: opposed, dur: T.left });
        else for (const a of opposed) for (const m of movesOf(a)) if (m.opposed) { m.yields = true; m.priority = 2; }
        stages.push({ through: list, left: lead ? list.filter(a => !opposed.includes(a)) : list, dur: list.some(a => a.rank === top) && top >= 3 ? T.major : T.minor });
      }
      // (and only if that makes fewer stages than giving each approach its own)
      if (!stages.every(safe) || stages.length >= entering.length) { stages = []; j.moves.forEach((m, i) => { m.opposed = was[i]; }); }
    }
  }
  // Odd-shaped junctions: each approach in turn, straight and left together.
  if (!stages.length) {
    for (const m of j.moves) { m.yields = false; m.priority = 3; }
    const each = entering.length > 4 ? T.minor - 4 : T.minor;       // keep the whole round from getting too long
    stages = entering.map(a => ({ through: [a], left: [a], dur: a.rank === top ? each + 2 : each - 2, split: true }));
  }

  const steps = [];
  let t = 0;
  for (const stage of stages) {
    // People may cross an arm while nothing is released from it and nothing runs straight onto it. Traffic
    // turning onto the arm has to give way to them - except during an arrow-only stage, which is the
    // drivers' turn.
    const arrowOnly = !stage.through.length;
    stage.walk = stage.dur < T.flash + 4 ? [] : j.arms.filter(arm => j.moves.every(m => !goes(m, stage)
      || m.arm !== arm && (m.to.from !== arm || m.turn === 'R' || m.turn === 'L' && !arrowOnly)));
    for (const [kind, dur] of [['green', stage.dur], ['amber', T.amber], ['allRed', T.allRed]]) { steps.push({ stage, kind, dur, at: t }); t += dur; }
  }
  // which approaches show a left-turn arrow
  for (const arm of entering) {
    arm.arrow = movesOf(arm).some(m => m.turn === 'L' && !m.yields) && stages.some(st => st.left.includes(arm) && (st.split || !st.through.includes(arm)));
  }
  const seed = Math.abs(Math.sin(j.x * 12.9898 + j.z * 78.233) * 43758.5453) % 1;
  return { stages, steps, cycle: t, offset: seed * t, odd };
}

// Is anyone on the crossings this movement passes over - the one ahead of its stop line, the one it leaves
// the junction by - in its way? Somebody at the far end of a long crossing, walking off it or not yet near,
// does not hold a turning car: only those within a few metres of the line it will drive.
// people: [{ x, z, edge }] as the people simulation keeps them.
export function walkersInWay(move, people, reach = 4.5) {
  const a = move.arm, b = move.to.from;
  if (!(a.walkers > 0) && !(b && b.walkers > 0)) return false;
  const to = move.to.pts;
  for (const p of people) {
    if (p.edge?.kind !== 'cross' || (p.edge.arm !== a && p.edge.arm !== b)) continue;
    const near = (pts, last) => {
      for (let i = 1; i <= last; i++) {
        const u = pts[i - 1], v = pts[i], dx = v[0] - u[0], dz = v[1] - u[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((p.x - u[0]) * dx + (p.z - u[1]) * dz) / l2));
        if (Math.hypot(p.x - u[0] - dx * t, p.z - u[1] - dz * t) < reach) return true;
      }
      return false;
    };
    // (the crossing ahead of the stop line may lie a little short of where the movement begins: the end of the lane counts too)
    if (near(move.pts, move.pts.length - 1) || near(to, Math.min(to.length - 1, 3)) || near(move.from.pts.slice(-2), 1)) return true;
  }
  return false;
}

// What a signalised junction shows at `time` (seconds). Returns { step, remain, arms, now }, where arms[arm.id]
// is { through, left: 'G' | 'Y' | 'R', walk: 'walk' | 'flash' | 'stop' } - the lamp for going straight
// or right, the lamp for turning left, and the signal for people crossing that arm.
const shown = (junction, step, remain, now) => {
  const stage = step.stage, lamp = on => (!on || step.kind === 'allRed' ? 'R' : step.kind === 'green' ? 'G' : 'Y');
  const arms = junction.arms.map(arm => ({
    through: lamp(stage.through.includes(arm)), left: lamp(stage.left.includes(arm)),
    walk: step.kind !== 'green' || !stage.walk.includes(arm) ? 'stop' : remain > T.flash ? 'walk' : 'flash',
  }));
  return { step, remain, arms, now };
};
export function signalState(junction, time) {
  const sig = junction.signal;
  if (sig.live) return responsive(junction, time);
  const t = ((time + sig.offset) % sig.cycle + sig.cycle) % sig.cycle;
  const step = sig.steps.findLast(s => s.at <= t);
  return shown(junction, step, step.dur - (t - step.at), time);
}

// Lights that answer to what is waiting. Where every approach has to be given its own green (an odd-shaped
// junction of four, five, six streets) a fixed round keeps each waiting out all the others, whether
// anything is on them or not: a minute and more at red before an empty crossing. Such junctions run their
// stages in the same order, with the same amber and all-red between, but
//  - a stage nobody is waiting for is passed over,
//  - a green ends early, once its own approaches are empty, if somebody else is waiting, and
//  - with nobody else waiting the green simply stays.
// Waiting: a car within 70 m of the line on a lane of the approach (the traffic keeps `lane.cars`), a call
// from the player's car (`arm.called`), someone on foot at a crossing (`arm.wanted`); the last two are the
// `now` of this state at the moment of asking, and lapse after a second and a half.
// The state is kept on the junction and moved on from call to call, so there must be one clock asking.
export function respond(graph) {
  for (const j of graph.junctions) {
    if (j.control !== 'signal' || !j.signal.odd || j.signal.live) continue;
    j.signal.top = Math.max(...j.arms.filter(a => a.entries.length).map(a => a.rank));
    j.signal.live = { k: -1, since: 0, end: 0, t: 0, out: null };
  }
}
const CLEARING = 10;           // seconds more of red all round, at most, for the crossing to empty
const SHORTEST = 6;            // seconds of green before it may be cut short
const LONGER = 1.3;            // how much longer than its fixed time a main road's green may run
function responsive(j, time) {
  const sig = j.signal, run = sig.live;
  if (run.out && run.t === time) return run.out;
  if (run.k < 0 || time < run.t || time - run.t > 5) {
    // (taken up where the fixed round would stand: at the start, and after a jump in time)
    const t = ((time + sig.offset) % sig.cycle + sig.cycle) % sig.cycle, k = sig.steps.findLastIndex(s => s.at <= t);
    if (run.k < 0) { run.k = k; run.since = time - (t - sig.steps[k].at); } else {
      // (after a jump: red all round first, never straight from one street's green to another's)
      run.k = sig.steps.findIndex(s => s.stage === sig.steps[k].stage && s.kind === 'allRed');
      run.since = time;
    }
    run.end = 0;
  }
  run.t = time;
  const near = l => !!l.cars && l.cars.some(c => l.len - c.s < 70);
  const cars = arm => arm.called > time - 1.5 || arm.entries.some(near);
  // (a stage for turning left only is wanted by those in a lane that turns left, not by the whole approach)
  const turning = arm => arm.called > time - 1.5 || arm.entries.some(l => l.out.some(m => m.turn === 'L') && near(l));
  const driven = stage => (stage.through.length ? stage.through.some(cars) || stage.left.some(cars) : stage.left.some(turning));
  // (someone on foot is waiting for a stage if it lets them across and the stage now running does not)
  const wanted = (stage, running) => driven(stage) || j.arms.some(a => a.wanted > time - 1.5 && stage.walk.includes(a) && !(running && running.walk.includes(a)));
  for (let turns = 0; turns < 8; turns++) {
    const step = sig.steps[run.k], gone = time - run.since;
    if (step.kind === 'green') {
      // (a main road keeps its green a while longer than the fixed round gave it, as long as cars are still
      // coming on it: its queue then clears in one go, where it used to take two rounds)
      const longest = step.dur * (step.stage.through.some(a => a.rank >= sig.top) ? LONGER : 1);
      if (!run.end && gone >= SHORTEST && (gone >= longest || !driven(step.stage)) && sig.stages.some(s => s !== step.stage && wanted(s, step.stage))) {
        // (people crossing are given their warning first)
        run.end = time + (step.stage.walk.length ? T.flash : 0);
      }
      if (!run.end || time < run.end) break;
      run.since = run.end;
      run.end = 0;
      run.k++;
      continue;
    }
    if (gone < step.dur) break;
    if (step.kind === 'allRed') {
      // the next stage in the round that somebody is waiting for (failing any, simply the next)
      const n = sig.stages.length, at = sig.stages.indexOf(step.stage);
      let pick = sig.stages[(at + 1) % n];
      for (let i = 1; i <= n; i++) { const s = sig.stages[(at + i) % n]; if (wanted(s, null)) { pick = s; break; } }
      // (red all round lasts until the way is clear for it - within reason: at a wide crossing the last cars of a
      // green are still a long way from the far side when the next would begin, and stood in its way for all of it)
      const going = m => pick.through.includes(m.arm) || pick.left.includes(m.arm);
      if (gone < step.dur + CLEARING && j.moves.some(m => going(m) && m.conflicts.some(o => !going(o) && o.cars && o.cars.length > 0))) break;
      run.since = time;
      run.k = sig.steps.findIndex(s => s.stage === pick && s.kind === 'green');
    } else { run.since += step.dur; run.k++; }
  }
  const step = sig.steps[run.k], gone = time - run.since;
  const remain = step.kind !== 'green' ? Math.max(0, step.dur - gone) : run.end ? run.end - time : Math.max(step.dur - gone, T.flash + 1);
  return (run.out = shown(j, step, remain, time));
}

// Is this lamp of a signal head lit? role: 'red' | 'amber' | 'arrow' | 'green'; s: the arm's entry in
// signalState().arms. While only the arrow runs, the red stays on beside it.
// The pedestrian head has 'walkRed' and 'walkGreen' (which flashes towards the end; `time` in seconds).
export const lampLit = (role, s, time = 0) => (role === 'green' ? s.through === 'G' : role === 'arrow' ? s.left === 'G'
  : role === 'amber' ? s.through === 'Y' || s.through === 'R' && s.left === 'Y'
    : role === 'walkRed' ? s.walk === 'stop' : role === 'walkGreen' ? s.walk === 'walk' || s.walk === 'flash' && time % 1 < 0.5
      : s.through === 'R' && s.left !== 'Y');

// May this movement go, given the junction's signal state?  'go' | 'yield' (go if the way is clear) | 'stop'
export function mayGo(move, state) {
  const lamp = state.arms[move.arm.id][move.turn === 'L' ? 'left' : 'through'];
  return lamp !== 'G' ? 'stop' : move.yields ? 'yield' : 'go';
}
