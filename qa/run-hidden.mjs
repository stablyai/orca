// run-hidden.mjs <log> <program> [args]: runs a program with a hidden console of its own (Windows PowerShell ends at once when started detached without one)
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const [, , log, program, ...args] = process.argv
const r = spawnSync(program, args, { encoding: 'utf8', windowsHide: true, timeout: 420000 })
appendFileSync(log, `HELPER ended ${r.status} ${r.error?.message ?? ''} ${r.stdout ?? ''} ${r.stderr ?? ''}\n`)
