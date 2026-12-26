import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
/** every saved terminal of a profile: how it ended, its folder, how often its files hold the marker */
export function histories(tag, marker) {
  const list = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } if (l.some((e) => e.name === 'meta.json') && /terminal-history/.test(d)) { const o = { id: d.slice(-70), files: l.map((e) => e.name) }; try { const m = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8')); Object.assign(o, { endedAt: m.endedAt, cwd: m.cwd, keys: Object.keys(m).join() }) } catch (e) { o.meta = String(e) } for (const e of l) try { const f = join(d, e.name), n = readFileSync(f, 'latin1').split(marker).length - 1; if (n) (o.marker ??= {})[e.name] = [n, statSync(f).size] } catch {} list.push(o) } for (const e of l) if (e.isDirectory()) walk(join(d, e.name)) }
  for (const r of ['ud', 'home']) walk(join(q.tmp, `${r}-${tag}`)); return list
}
export const logHistories = (when, tag, marker) => q.log(`HISTORY ${when}: ` + JSON.stringify(histories(tag, marker)).slice(0, 5000))
