// records, every few seconds and only reading: Windows processes and job members under each terminal's wsl.exe, and in the distro the processes that carry a pane key (that one variable's value, never another)
import * as q from './lib.mjs'
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const WIN = join(q.out, 'pane-windows.txt'), LIN = join(q.out, 'pane-distro.txt'), GUEST = `last=; while :; do s=$(for d in /proc/[0-9]*; do k=$(tr '\\0' '\\n' < $d/environ 2>/dev/null | sed -n 's/^ORCA_PANE_KEY=//p' | head -n 1); [ -n "$k" ] && echo "$(basename $d) parent $(sed 's/.*) //' $d/stat | cut -d' ' -f2) $(tr '\\0' ' ' < $d/cmdline | cut -c1-80) | $k"; done 2>/dev/null); if [ "$s" = "$last" ]; then echo "== $(date -u +%T) same"; else echo "== $(date -u +%T)"; echo "$s"; last=$s; fi; sleep 5; done`
let kids = []
/** ends the case early when a side records nothing: a run without the record proves nothing */
export async function ready() { for (let i = 0; i < 30; i++) { const t = latest(); if (/WINDOWS last[^]*owner \d+[^]*job held by/.test(t) && /DISTRO last[^]*\d+ parent/.test(t)) return t; await q.sleep(2000) } throw new Error('SETUP: the terminal is not recorded: ' + latest().slice(0, 1500)) }
export function watch(distro, user = 'u') {
  if (kids.length) return; const keep = {}; for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PSModulePath', 'ComSpec']) if (process.env[k]) keep[k] = process.env[k]
  const a = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(q.here, 'pane-watch.ps1'), '-Out', WIN], { env: keep, windowsHide: true, stdio: 'ignore' }), b = spawn('wsl.exe', ['-d', distro, '-u', user, '-e', 'bash', '-c', `echo ${Buffer.from(GUEST).toString('base64')}|base64 -d|bash`], { env: keep, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  b.stdout.on('data', (d) => appendFileSync(LIN, d)); kids = [a, b]; process.on('exit', () => kids.forEach((k) => k.kill()))
}
/** the newest full record of both sides, as text for the log */
export const latest = () => [WIN, LIN].map((f) => { try { const t = readFileSync(f, 'utf8').replace(/^\uFEFF/, '').split(/^(?=== )/m).filter(Boolean), full = t.findLast((x) => !/^== \S+ same\s*$/.test(x)); return `${f === WIN ? 'WINDOWS' : 'DISTRO'} last look ${t.at(-1)?.slice(3, 20).split(/\s/)[0]}, unchanged since:\n${full}` } catch (e) { return String(e.code ?? e) } }).join('\n')
