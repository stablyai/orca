// a breakpoint in Orca's main process whose condition does something and never stops there; the build is not changed
import * as q from './lib.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
/** re: found in the built main files; the breakpoint sits where group "at" starts, or at the match. Lives as long as the returned socket */
export async function breakpoint(re, condition) {
  const dir = join(q.root, 'out/main'), files = readdirSync(dir, { recursive: true }).filter((f) => /\.(js|cjs|mjs)$/.test(f)); let hit = null
  for (const f of files) { const t = readFileSync(join(dir, f), 'utf8'), m = re.exec(t); if (m) { const at = m.index + (m.groups?.at !== undefined ? m[0].indexOf(m.groups.at) : 0), before = t.slice(0, at).split('\n'); hit = { f, line: before.length - 1, column: before.at(-1).length, text: t.slice(at, at + 60) }; condition = condition(m); break } } if (!hit) { q.log(`BREAKPOINT: ${re} is not in the build`); return null }
  for (let i = 0; i < 60; i++) { try { const l = await (await fetch(`http://127.0.0.1:${q.CDP + 1}/json/list`, { signal: AbortSignal.timeout(2000) })).json(), ws = new WebSocket(l[0].webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j }); const back = new Map(); let id = 0; const send = (method, params = {}) => new Promise((r) => { const n = ++id; back.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) }); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === 'Debugger.paused') void send('Debugger.resume'); back.get(d.id)?.(d) }; await send('Debugger.enable'); const b = await send('Debugger.setBreakpointByUrl', { urlRegex: basename(hit.f).replace(/[.$]/g, '\\$&') + '$', lineNumber: hit.line, columnNumber: hit.column, condition }); q.log(`BREAKPOINT ${JSON.stringify(hit)}: ${JSON.stringify(b.result ?? b.error).slice(0, 300)}`); return ws } catch { await q.sleep(300) } } q.log('BREAKPOINT: no connection'); return null
}
