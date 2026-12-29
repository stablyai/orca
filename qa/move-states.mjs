// follows wsl-move-orchestrator.json: which state each distro's move is in, and whether two are ever "moving" at once
import { readFileSync } from 'node:fs'
import * as q from './lib.mjs'
export function follow(tag) {
  const t0 = Date.now(), at = () => Math.round((Date.now() - t0) / 100) / 10, history = [], both = []; let file = null, last = '', reads = 0
  const read = () => {
    try { file ??= q.stateFiles(tag).find((f) => /wsl-move-orchestrator\.json$/.test(f)) ?? null; if (!file) return
      const s = Object.values(JSON.parse(readFileSync(file, 'utf8')).distros).map((r) => [r.distro, r.state.kind, r.state.reason ?? r.state.blockers?.map((b) => b.kind).join('+') ?? '']), t = JSON.stringify(s); reads++
      const m = s.filter(([, k]) => k === 'moving').map(([d]) => d); if (m.length > 1) both.push([at(), m]); if (t !== last) { last = t; history.push([at(), s]); q.log(`MOVE STATES +${at()} s ${t.slice(0, 500)}`) }
    } catch {}
  }
  const timer = setInterval(read, 250); return { read, at, history, both, end: () => { clearInterval(timer); read(); return { reads, history, bothMovingAt: both.slice(0, 5), everMoving: [...new Set(history.flatMap(([, s]) => s.filter(([, k]) => k === 'moving').map(([d]) => d)))] } } }
}
