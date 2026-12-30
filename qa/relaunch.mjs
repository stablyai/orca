// does a relaunched Orca stay up in this test's way of starting it, and if not, what ends it: Windows' own process records plus a probe inside each main process
import * as q from './lib.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const { log, sleep, js } = q
/** Windows writes every process start with its command line, and every end with its exit code */
export function audit() { log('audit ' + q.ps(`auditpol /set /subcategory:'{0CCE922B-69AE-11D9-BED3-505054503030}' /success:enable; auditpol /set /subcategory:'{0CCE922C-69AE-11D9-BED3-505054503030}' /success:enable; New-Item -Force 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\\Audit' | Out-Null; Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\\Audit' ProcessCreationIncludeCmdLine_Enabled 1 -Type DWord; wevtutil sl Security /ms:536870912`, 60000).slice(-200)) }
export const probe = () => ({ QA_PROBE_DIR: q.out, NODE_OPTIONS: ['relaunch-probe.cjs', 'no-parent.cjs'].map((f) => `--require ${join(import.meta.dirname, f).replaceAll('\\', '/')}`).join(' ') })
export function records(since) {
  log('PROCESS RECORDS\n' + q.ps(`$s=[DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime; Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688,4689;StartTime=$s} -ErrorAction SilentlyContinue | Sort-Object RecordId | % { $x=[xml]$_.ToXml(); $d=@{}; $x.Event.EventData.Data | % { $d[$_.Name]=$_.'#text' }; $n="$($d.NewProcessName)$($d.ProcessName)"; if($_.Id -eq 4688){$n=$d.NewProcessName}else{$n=$d.ProcessName}; if($n -match 'electron|orca|WerFault'){ $u=$_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss.fff'); if($_.Id -eq 4688){ if($d.CommandLine -notmatch '--type=(gpu|renderer|utility)'){"$u START $([Convert]::ToInt32($d.NewProcessId,16)) by $([Convert]::ToInt32($d.ProcessId,16)) $($d.CommandLine)"} } else {"$u END $([Convert]::ToInt32($d.ProcessId,16)) code $($d.Status)"} } }`, 120000).slice(0, 12000))
}
const seenProbes = new Set()
export function probes() { for (const f of readdirSync(q.out).filter((x) => /^probe-/.test(x)).sort()) { const t = readFileSync(join(q.out, f), 'utf8'); if (seenProbes.has(f + t.length)) continue; seenProbes.add(f + t.length); const l = t.split('\n'); log(`PROBE ${f}\n` + [...l.slice(0, 6), '...', ...l.slice(6).slice(-30)].join('\n').slice(0, 9000)) } }
/** one restart asked for in the app; true when another main process shows the page and still does 40 s later */
/** a packaged app: judged by its main processes, as the debugging port can stay with left-over children. globalThis.PAGE_LOST says that this script can no longer look into the app that came back */
async function packed(t, ask) {
  const ud = globalThis.PACKED_TAG, mains = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='Orca.exe'" | ? { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -match '${ud}' } | % { "$($_.ProcessId) $($_.CreationDate.ToUniversalTime().ToString('HH:mm:ss')) kids $((Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $_.ProcessId)).Count)" }`).split(/\r?\n/).filter(Boolean)
  const a = mains(), old = a.map((x) => x.split(' ')[0]), busy = a.filter((x) => Number(x.match(/kids (\d+)/)?.[1]) > 1).map((x) => x.split(' ')[0]), t0 = Date.now(); log(`${t}: main processes ${JSON.stringify(a)}; asked: ` + await Promise.race([Promise.resolve(ask()).then((x) => JSON.stringify(x) ?? 'nothing').catch(String), sleep(15000).then(() => 'no answer in 15 s')])); q.dropFocus()
  let fresh = null, ms = null, last = ''; while (Date.now() - t0 < 150000 && !(fresh && Date.now() - t0 - ms > 45000)) { const b = mains(); if (JSON.stringify(b) !== last) { last = JSON.stringify(b); log(`+${Math.round((Date.now() - t0) / 1000)} s main processes ${last}`) } const f = b.find((x) => !old.includes(x.split(' ')[0])); if (f && !fresh) { fresh = f.split(' ')[0]; ms = Date.now() - t0 } await sleep(1500) }
  const end = mains(), ok = !!fresh && !end.some((x) => busy.includes(x.split(' ')[0])) && end.some((x) => Number(x.match(/kids (\d+)/)?.[1]) > 1); globalThis.PAGE_LOST = !await Promise.race([js('return !!document.body').catch(() => null), sleep(8000)]); log(`RESULT ${t}: ${ok ? 'came back by itself' : 'DID NOT come back'}, new process after ${ms} ms, at the end ${JSON.stringify(end)}; the page ${globalThis.PAGE_LOST ? 'can not be reached by this script' : 'answers'}`); return ok }
export async function restart(t, ask) {
  if (globalThis.PACKED_EXE) return packed(t, ask)
  const id = q.portOwner(), t0 = Date.now(); log(`${t}: asked in ${id}: ` + await Promise.race([Promise.resolve(ask()).then((x) => JSON.stringify(x) ?? 'nothing').catch((e) => String(e)), sleep(15000).then(() => 'no answer in 15 s')])); q.dropFocus(); let now = null, first = null
  while (Date.now() - t0 < 120000) { await sleep(2000); const p = q.portOwner(); if (p && p !== id && await Promise.race([js('return !!document.body').catch(() => null), sleep(6000)])) { first ??= Date.now() - t0; now = p; if (Date.now() - t0 - first > 40000) break } }
  const last = q.portOwner(), ok = !!now && last === now; log(`RESULT ${t}: ${ok ? `came back by itself after ${first} ms as ${now} and stays` : `DID NOT stay up (first page ${first}, pid ${now}, at the end ${last})`}`); records(t0 - 3000); probes(); return ok
}
const ways = { restart: () => js('return await window.api.app.restart()'), relaunch: () => js('return await window.api.app.relaunch()') }
export async function control() {
  audit(); for (const [n, extra] of [['as the tests start it', {}], ['without --inspect', { QA_NO_INSPECT: '1' }], ['started by Windows, outside the job', { QA_WMI: '1' }]]) for (const w of Object.keys(ways)) {
    const tag = 'ctl' + (n.length + w.length); try { log(`\n===== ${n}, ${w}`); log(await q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0', ...probe(), ...extra })); await q.basics(); await restart(`control ${w}, ${n}`, ways[w]); await q.shot(`${tag}-end`).catch(() => '') } catch (e) { log(`RESULT control ${w}, ${n}: THREW ${e.stack}`); probes() } log(q.ps(`Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force`)); await sleep(5000)
  } process.exit(0)
}
