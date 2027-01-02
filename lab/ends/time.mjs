// Start to answer of a Node daemon, before and after the change, in turn.
import { spawnSync } from 'node:child_process'; import * as fs from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os'
const env = { ...process.env, LAB_KEEP: '1', ORCA_TELEMETRY_DISABLED: '1', ORCA_BACKGROUND_LAUNCH: '1' }, all = { new: [], old: [] }, med = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
const app = (k, ud, x = '0') => { const r = spawnSync(process.execPath, [join(import.meta.dirname, k === 'old' ? 'old' : '.', 'session.mjs'), ud, '2.0.0', '0', x], { encoding: 'utf8', env, timeout: 90000 }); try { return JSON.parse(r.stdout.trim().split('\n').at(-1)) } catch { throw new Error(r.stdout + r.stderr) } }
for (let i = 0; i < 21; i++) for (const k of i % 2 ? ['old', 'new'] : ['new', 'old']) { const ud = fs.mkdtempSync(join(tmpdir(), 'endt-')), r = app(k, ud); if (i) all[k].push(r.rows.find((x) => x.ready_ms)?.ready_ms); app(k, ud, 'stop'); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) }
for (const k of ['old', 'new']) console.log('READY', k, 'median', med(all[k]), 'all', all[k].join(' '))
