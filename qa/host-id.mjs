// #81868: a host server that started without the distro's Windows registration id
import * as q from './lib.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cpus } from 'node:os'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const unc = (w, p = 'cw') => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\${p}`
const root = (script) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--exec', 'bash', '-s'], { input: script + '\n', encoding: 'utf8', timeout: 30000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const registryId = () => q.ps(`Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss | ? { $_.GetValue('DistributionName') -eq 'qarun' } | % { $_.PSChildName.Trim('{','}').ToLower() }`)
// pid and id of every server process; the id itself is only compared
const server = (t) => { const id = registryId(), out = root(`for p in $(pgrep -f '[o]rcad'); do tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep -q '^ORCA_WSL_ORCAD_HOST=' && h=wsl-host || h=no-host-mark; g=$(tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | sed -n 's/^ORCA_WSL_DISTRO_GUID=//p'); echo "$p $(cat /proc/$p/comm) $h id=$g"; done`)
  const l = out.split('\n').map((x) => x.replace(/id=(.*)$/, (_, g) => 'id ' + (!g ? 'NOT SET' : g.trim().toLowerCase() === id ? 'SET, same as the registry' : 'SET, DIFFERENT'))); log(`SERVER ${t}: ${l.join(' | ') || 'none'}`); const m = l.filter((x) => / MainThread /.test(x)); return { pids: m[0]?.split(' ')[0], text: m.join(' | ') } }
const KEY = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\reg.exe"
const regBroken = (on) => { const r = on ? q.ps(`New-Item -Path '${KEY}' -Force | Out-Null; Set-ItemProperty -Path '${KEY}' -Name Debugger -Value 'C:\\Windows\\System32\\timeout.exe'`) : q.ps(`Remove-Item -Path '${KEY}' -Recurse -Force -ErrorAction SilentlyContinue`); const t = q.sh('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss']); log(`reg.exe ${on ? 'made to fail' : 'works again'}: ${r} -> ${t.replace(/\s+/g, ' ').slice(0, 120)}`); return on ? /exit/.test(t) : !/exit/.test(t) }
const status = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state,x.detail,x.deferredUpdate])`)
const ready = async () => { let s; for (let i = 0; i < 60; i++) { try { s = await status(); if (s.some((x) => x[1] === 'ready')) break } catch {} await q.sleep(2000) } await q.sleep(12000); s = await status().catch(String); log('HOST ' + JSON.stringify(s).slice(0, 900)); return s }
const row = async (name) => { const r = await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3500);const s=document.querySelector('[data-settings-section="wsl-hosts"]');return {row:s?.innerText.replace(/\\n+/g,' | ').slice(-900),buttons:[...(s?.querySelectorAll('button')||[])].map(b=>b.innerText.trim()||b.getAttribute('aria-label'))}`); log(`ROW ${name} ` + JSON.stringify(r)); await q.shot(name); return r }
const paths = () => js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`)
const slept = () => readdirSync(q.out).filter((f) => /^app-.*\.log$/.test(f)).reduce((n, f) => n + (readFileSync(join(q.out, f), 'utf8').match(/Slept terminal history/g) || []).length, 0)
const move = async (t, w, p) => { const n = slept(); const r = await step(`move, ${t}`, () => q.moveAll('qarun'), 300); log(`MOVE ${t}: ` + JSON.stringify(r).slice(-2200)); const l = await paths(); const ok = l.includes(`/home/u/${w}/${p}`); log(`MOVED ${t}: ${ok}; terminal pauses logged during it: ${slept() - n}; ${JSON.stringify(l)}`); await q.leaveSettings().catch(() => {}); return ok }
const start = (t) => step(t, () => q.startApp(T, OFF)), quit = () => step('quit', async () => (await q.quitApp()).slice(0, 60)), kill = () => step('kill', async () => (await q.killApp()).slice(0, 40))
const add = (p) => step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p }))
const shells = (d) => root(`for p in $(pgrep -x bash); do [ "$(readlink /proc/$p/cwd)" = "${d}" ] && printf '%s ' $p; done`)
let T
async function begin(tag, w) {
  T = tag; regBroken(false); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); q.ps(`New-Item -ItemType Directory -Force C:\\${w}o | Out-Null; Set-Content C:\\${w}o\\o.txt 'base'; git -C C:\\${w}o init -q -b main; git -C C:\\${w}o -c user.name=qa -c user.email=qa@example.invalid add -A; git -C C:\\${w}o -c user.name=qa -c user.email=qa@example.invalid commit -qm base`)
  await start('start app'); await step('settings', q.basics); await add(unc(w)); await add(`C:\\${w}o`); await step('add host', () => q.addHost('qarun'), 300)
}
// Add host needs the registry too, so a failing reg.exe leaves no host at all: the server is ended and started again by hand, same command and environment, only without the id
function withoutId(t) {
  log('relaunch: ' + root(`m() { for x in $(pgrep -f '[o]rcad'); do [ "$(cat /proc/$x/comm)" = MainThread ] && echo $x; done; }; p=$(m | head -1); [ -z "$p" ] && { echo no server; exit; }; echo "main processes $(m | tr '\n' ' ')"; mapfile -d '' E < /proc/$p/environ; mapfile -d '' C < /proc/$p/cmdline; d=$(readlink /proc/$p/cwd); u=$(stat -c %u /proc/$p); g=$(stat -c %g /proc/$p); pkill -f '[o]rcad'; sleep 4; F=(); for e in "\${E[@]}"; do case "$e" in ORCA_WSL_DISTRO_GUID=*) ;; *) F+=("$e");; esac; done; cd "$d"; setsid -f setpriv --reuid=$u --regid=$g --init-groups env -i "\${F[@]}" "\${C[@]}" </dev/null >>/tmp/no-id.log 2>&1; sleep 8; echo "after $(m | tr '\n' ' ')"; tail -c 600 /tmp/no-id.log`))
  return /NOT SET/.test(server(`${t}: started by hand without the id`).text)
}
// the app itself starts the server while its read of the distro's id fails: only reg.exe calls made on behalf of that read are ended, in the running app
const failIdReads = (skip) => q.mainJs(`const cp=require('child_process');if(globalThis.__qaReg)return 'already';globalThis.__qaReg={failed:0,passed:0,armed:false,stacks:[]};Error.stackTraceLimit=60;const real=cp.spawn;cp.spawn=function(file,args,opts){const R=globalThis.__qaReg;if(/reg\\.exe$/i.test(String(file))&&/Lxss/.test(String(args))&&R.armed){const s=new Error().stack;R.stacks.push(s.split('\\n').slice(2).map(l=>l.trim().replace(/^at /,'').replace(/ \\(.*[\\\\\\/]/,' (')).join(' < ').slice(0,900));if(R.passed>=${skip}){R.failed++;return real.call(cp,process.env.SystemRoot+'\\\\System32\\\\where.exe',['/Q','no-such-file-qa'],opts)}R.passed++}return real.apply(cp,arguments)};require('module').syncBuiltinESMExports();return 'ready, ${skip} registry reads after the click will work'`)
const idReads = () => q.mainJs('return JSON.stringify(globalThis.__qaReg??null)')
const press = (re) => q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/${re}/.test(b.innerText.trim()))`))
async function startWithoutId(t) {
  for (const skip of [1, 2, 0, 3]) {
    for (let i = 0; i < 4 && q.running().includes('qarun'); i++) await step('stop the distro', () => q.stopDistro('qarun')); if (q.running().includes('qarun')) { log('SETUP: the distro does not stop'); return false }
    await start(`${t}: start, distro stopped`); log(await failIdReads(skip)); await row(`${T}-${t.replace(/\W+/g, '')}-stopped-${skip}`); await q.sleep(3000); await q.mainJs('globalThis.__qaReg.armed=true;return 1'); log('start button: ' + JSON.stringify(await press('^(Start|Connect|Reconnect)$'))); await q.sleep(15000); await ready(); log('id reads ' + await idReads()); await q.leaveSettings()
    if (q.running().includes('qarun') && /MainThread .*NOT SET/.test(server(`${t}: started by the app without the id`).text)) { q.hold('qarun'); return true } await quit()
  }
  return false
}
const hostTerminal = (w) => step('terminal on the host', async () => { const f = await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);if(!(g().tabsByWorktree[w.id]||[]).length){g().createTab(w.id);await zz(6000)}const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`, { p: `/home/u/${w}/cw` }); await q.type('sleep 54321'); const W = await q.win(); await W.press('Enter', 13); await q.sleep(500); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); W.close(); await q.sleep(3000); return [f, busy()] })
async function rest(tag, w, e) {
    const f = server('case 3, after the restart'), r = await row(tag + '-3-row'); await q.leaveSettings(); log(`RESULT case 3: pid kept ${e.pids === f.pids}, offers restart ${r.buttons.includes('Restart as WSL host')}, still running ${busy()}`)
    await add(unc(w, 'ok')); await step('open ok', () => openIt(unc(w, 'ok'))); await q.sleep(6000); const s0 = shells(`/home/u/${w}/ok`); const said = await projectMove('case 3 move', 'ok'); await shut(); const m = (await paths()).includes(`/home/u/${w}/ok`); log(`RESULT case 3: dialog ${said.slice(0, 700)}`); log(`RESULT case 3: moved ${m} (must be refused), shells in ok before [${s0}] after [${shells(`/home/u/${w}/ok`)}], host terminal ${busy()}`)
    await row(tag + '-4-before'); log('Restart as WSL host: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Restart as WSL host$/.test(b.innerText.trim()))`))); await q.sleep(2500); await q.shot(tag + '-4-asks'); log('it asks ' + JSON.stringify(await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>[e.innerText.replace(/\\n+/g,' | '),[...e.querySelectorAll('button')].map(b=>b.innerText.trim())])`))); log('confirm: ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(b=>/^End terminals and restart|^Restart/.test(b.innerText.trim())).pop()`)))
    await q.sleep(8000); await ready(); const h = server('case 4, after Restart as WSL host'); await row(tag + '-4-after'); await q.leaveSettings(); log(`RESULT case 4: new pid ${f.pids !== h.pids}, id set ${/SET, same/.test(h.text)}, host terminal [${busy()}], moved ${await move('case 4', w, 'ok')}`); await kill()
}
// the project's own menu item "Move to <distro> host…", its dialog and the result
const dialog = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast],[data-testid=wsl-move-result]')].filter(e=>e.offsetParent||e.getClientRects().length).map(e=>[e.innerText.replace(/\\n+/g,' | ').slice(0,900),[...e.querySelectorAll('button')].map(b=>(b.innerText.trim()||b.getAttribute('aria-label'))+(b.disabled?' (off)':''))])`).catch((e) => 'window reloading: ' + e.message)
const shut = async () => { for (let i = 0; i < 2; i++) { await q.esc(); await q.sleep(700) } }
export async function projectMove(t, name) {
  await q.leaveSettings(); const o = [await q.click(q.rect(`[...document.querySelectorAll('button[aria-label^="Project actions"]')].find(b=>b.getAttribute('aria-label').endsWith(' '+A.name))`), { name })]; await q.sleep(1500); o.push(await js(`return [...document.querySelectorAll('[role=menuitem]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim())`), await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^Move to .* host/.test(e.innerText.trim()))`))); log(`${t}: project menu ` + JSON.stringify(o)); if (!/clicked/.test(String(o[2]))) { await q.esc(); return 'NO ITEM' }
  let d; for (let i = 0; i < 60; i++) { await q.sleep(1000); d = await dialog(); if (i > 3 && !/Checking the project/.test(JSON.stringify(d))) break } log(`${t}: dialog ` + JSON.stringify(d)); await q.shot(`${T}-${t.replace(/\W+/g, '-')}-dialog`)
  const b = await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^(Move|Add .*and move|Start|Continue)/.test(b.innerText.trim())&&!b.disabled)`)); log(`${t}: pressed ${b}`); const t0 = Date.now(); let last = '', same = 0
  if (/clicked/.test(String(b))) for (; Date.now() - t0 < 240000; ) { await q.sleep(1500); const x = JSON.stringify(await dialog()); if (x !== last) { log(`${t}: ${Date.now() - t0} ms ${x.slice(0, 1200)}`); last = x; same = 0 } else if (++same > 12) break }
  await q.shot(`${T}-${t.replace(/\W+/g, '-')}-end`); return last || JSON.stringify(d)
}
const NEWTEXT = /Windows didn.t give Orca its list of installed WSL distros\. Try again in a moment/, OLDTEXT = /not an installed WSL distro/
const verdict = (t, x) => log(`RESULT ${t}: new sentence ${NEWTEXT.test(x)}, "not an installed" ${OLDTEXT.test(x)}`)
// how: fail = reg.exe answers with an error; hang = it stays past Orca's 5 s limit
const regState = (how) => { if (how === 'ok') return regBroken(false); const v = how === 'fail' ? 'C:\\Windows\\System32\\timeout.exe' : 'C:\\Windows\\System32\\cmd.exe /d /c ping -n 25 127.0.0.1 >nul & rem'; log(q.ps(`New-Item -Path '${KEY}' -Force | Out-Null; Set-ItemProperty -Path '${KEY}' -Name Debugger -Value '${v}'`)); const t0 = Date.now(), r = spawnSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'], { encoding: 'utf8', timeout: 9000, windowsHide: true }); log(`reg.exe ${how}: after ${Date.now() - t0} ms status ${r.status} ${r.error?.code ?? ''}, output ${JSON.stringify(String(r.stdout).slice(0, 60))}`); return how === 'fail' ? r.status !== 0 : r.error?.code === 'ETIMEDOUT' }
const openPicker = async (t) => { await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3500);return 1`); log('Add WSL distro ' + await press('^Add WSL distro$')); await q.sleep(9000); return see(t) }
const see = async (t) => { const d = await dialog(); log(`PICKER ${t}: ` + JSON.stringify(d)); await q.shot(`${T}-picker-${t.replace(/\W+/g, '-')}`); return JSON.stringify(d) }
const choose = async () => { const a = await q.click(q.rect(`document.querySelector('#add-wsl-distro')`)); await q.sleep(1200); const l = await js(`return [...document.querySelectorAll('[role=option]')].map(e=>e.innerText.replace(/\\n+/g,' '))`), b = await q.click(q.rect(`[...document.querySelectorAll('[role=option]')].find(e=>/^qarun/.test(e.innerText.trim()))`)); for (let i = 0; i < 160 && !await js(`return !document.querySelector('[data-slot=select-content]')`); i++) await q.sleep(250); await q.sleep(300); log('choose ' + JSON.stringify([a, l, b])); return /clicked/.test(String(b)) }
// Add right after choosing did nothing in round 1 (both builds): what the button's click event looked like is logged, and a second press after 6 s is counted
const spy = () => js(`window.__ck=[];if(!window.__cks){window.__cks=1;for(const t of ['pointerdown','click'])document.addEventListener(t,e=>window.__ck.push([t,e.detail,e.target?.closest?.('button')?.innerText?.trim()??e.target?.tagName]),true)}return 1`)
const pressIn = async (re, wait) => {
  const hit = () => q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button')].filter(b=>/${re}/.test(b.innerText.trim())).pop()`)), look = () => dialog().then((d) => JSON.stringify(d)), isAdd = re.startsWith('^Add')
  await spy(); const was = await look(); let b = await hit()
  if (isAdd) { const t0 = Date.now(); let changed = false; while (Date.now() - t0 < 6000 && !(changed = (await look()) !== was)) await q.sleep(200); const ev = JSON.stringify(await js('return window.__ck').catch(() => null)); log(`first press: something changed ${changed}, events ${ev}`); if (!changed) { log('NOTE: the first press did nothing, pressed again'); b = await hit() } }
  await q.sleep(wait); return String(b)
}
async function added(ms = 120000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await status().catch(() => [])).some((x) => x[1] === 'ready')) return true; await q.sleep(2000) } return false }
// notes in the distro, four times a second, every server process and whether it has an id
const watchServers = () => { const c = spawn('wsl.exe', ['-d', 'qarun', '-u', 'root', '--exec', 'bash', '-s'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); let o = ''; c.stdout.on('data', (d) => { o += d }); c.stdin.end(`while :; do for p in $(pgrep -f '[o]rcad'); do [ "$(cat /proc/$p/comm 2>/dev/null)" = MainThread ] || continue; tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep -q '^ORCA_WSL_DISTRO_GUID=.' && i=id || i=NO-ID; echo "$(date -u +%T) $p $i"; done; sleep 0.25; done\n`); return () => { c.kill(); const seen = new Map(); for (const l of o.trim().split('\n').filter(Boolean)) { const [t, pid, i] = l.trim().split(' '), k = pid + ' ' + i; seen.set(k, [seen.get(k)?.[0] ?? t, t]) } return [...seen].map(([k, [a, b]]) => `${k} ${a}..${b}`).join(' | ') || 'none' } }
// the first <n> registry reads of the server's own launch fail; every other read works
const failLaunchReads = (n) => q.mainJs(`const cp=require('child_process');const R=globalThis.__qaReg={failed:0,passed:0,on:false,stacks:[]};Error.stackTraceLimit=60;const real=cp.spawn;cp.spawn=function(file,args,opts){if(/reg\\.exe$/i.test(String(file))&&/Lxss/.test(String(args))){const s=new Error().stack;if(/deployAndLaunch|orcadLaunchEnv/.test(s))R.on=true;const fail=R.on&&R.failed<${n};R.stacks.push((fail?'FAILED ':'worked ')+((s.match(/deployAndLaunch|orcadLaunchEnv|holdDuring/)||['other'])[0]));if(fail){R.failed++;return real.call(cp,process.env.SystemRoot+'\\\\System32\\\\where.exe',['/Q','no-such-file-qa'],opts)}R.passed++}return real.apply(cp,arguments)};require('module').syncBuiltinESMExports();return 'ready, ${n} reads of the launch will fail'`)
const cases = {
  // first install of the server, the first <n> reads of the distro's id fail
  async first(tag, w, n) {
    T = tag; regBroken(false); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log('no server yet: ' + root(`pkill -f '[o]rcad'; sleep 3; rm -rf /home/u/.orca-remote /home/u/.orca-wsl; ls -A /home/u | tr '\n' ' '; pgrep -fc '[o]rcad'`))
    await start('start app'); await step('settings', q.basics); await add(unc(w)); if (n) log(await failLaunchReads(n)); const seen = watchServers(); await step('add host', () => q.addHost('qarun'), 300); await ready(); const s = seen(); log('SERVERS DURING ADD HOST ' + s); if (n) log('id reads ' + await idReads())
    const a = server('after Add host'), without = /NO-ID/.test(s); if (n && !without) log('SETUP: no server ever started without the id, so this proves nothing about the restart'); await row(tag + '-added'); await q.leaveSettings()
    log(`RESULT first install, ${n} reads failed: a server without the id was seen ${without}, id set at the end ${/SET, same/.test(a.text)}`); log(`RESULT first install, ${n} reads failed: moved ${await move('first install', w, 'cw')}`)
    await quit(); await start('next start'); await ready(); const b = server('next connect'); log(`RESULT next connect: same pid ${a.pids === b.pids}, id set ${/SET, same/.test(b.text)}`); await kill()
  },
  async reglist(tag, w, how) {
    T = tag; regBroken(false); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await start('start app'); await step('settings', q.basics); await step('WSL hosts on', () => js(`await g().updateSettings({experimentalWslHosts:true});await zz(2500);return 1`)); await add(unc(w)); await add(unc(w, 'ok'))
    // 1. the picker already lists the distro, then Windows stops answering, then Add
    await openPicker('working'); if (!await choose()) log('NOTE: qarun was not chosen'); if (!regState(how)) { log('SETUP: reg.exe still answers'); regState('ok'); return void await kill() }
    log('Add ' + await pressIn('^Add( |$)', 15000)); verdict(`add, ${how}`, await see(`${how}, after Add`)); log('Refresh ' + await pressIn('^Refresh$', 9000)); await see(`${how}, after Refresh`); await shut(); await openPicker(`${how}, opened during it`); await shut()
    // 2. without a host the project menu has no Move item, so the move is tested in 4
    // 3. reg.exe answers again
    regState('ok'); await q.sleep(2000); await openPicker('answers again'); log('Refresh ' + await pressIn('^Refresh$', 6000)); if (!await choose()) log('NOTE: qarun was not chosen'); log('Add ' + await pressIn('^Add( |$)', 4000)); const ok = await added(); await see('added'); log(`RESULT add works again after ${how}: ${ok}`); await q.sleep(8000); await shut()
    // 4. the host exists, Windows stops answering, move
    if (ok) { regState(how); verdict(`move with a host, ${how}`, await projectMove(`move with a host, ${how}`, 'cw')); await shut(); await q.sleep(3000); log('PATHS ' + JSON.stringify(await paths())); regState('ok'); await q.sleep(2000); for (const n of ['cw', 'ok']) if (!(await paths()).includes(`/home/u/${w}/${n}`)) { await projectMove(`move ${n}, answers again`, n); await q.sleep(8000); await shut() } const l = await paths(); log(`RESULT moves work again after ${how}: cw ${l.includes(`/home/u/${w}/cw`)}, ok ${l.includes(`/home/u/${w}/ok`)}`) } await kill()
  },
  async noid(tag, w) {
    await begin(tag, w); await ready(); server('before'); await quit(); if (!await startWithoutId('case 2')) return void (log('SETUP: the server has an id, cases 2 to 4 not run'), await kill())
    await quit(); const c = server('case 2, before the next start'); await start('case 2, next start, reads work'); await ready(); const d = server('case 2, after it'); await row(tag + '-2-after'); await q.leaveSettings(); log(`RESULT case 2: new pid ${c.pids !== d.pids}, id set ${/SET, same/.test(d.text)}`); log(`RESULT case 2: moved ${await move('case 2', w, 'cw')}`); server('case 2, after the move')
    if (!(await paths()).includes(`/home/u/${w}/cw`)) return void (log('cases 3 and 4 need a project on the host: not run'), await kill())
    await quit(); if (!await startWithoutId('case 3')) return void (log('SETUP: the server has an id, cases 3 and 4 not run'), await kill())
    await step('open the moved project', () => openIt(`/home/u/${w}/cw`)); await hostTerminal(w); if (!/54321/.test(busy())) log('SETUP: no busy terminal on the host')
    const e = server('case 3, before the restart'); await quit(); await start('case 3, next start, reads work'); await ready(); await rest(tag, w, e)
  },
  async ids(tag, w) {
    await begin(tag, w); await ready(); const a = server('case 1, after Add host'); await quit(); await start('start again'); await ready(); const b = server('case 1, next connect'); log(`RESULT case 1: id set ${/SET, same/.test(b.text)}, same pid ${a.pids === b.pids}`)
    await quit(); if (!withoutId('case 2')) return void log('SETUP: no server without an id, cases 2 to 4 not run')
    const c = server('case 2, before the start'); await start('case 2, start'); await ready(); const d = server('case 2, after the start'); await row(tag + '-2-after'); await q.leaveSettings(); log(`RESULT case 2: new pid ${c.pids !== d.pids}, id set ${/SET, same/.test(d.text)}, moved ${await move('case 2', w, 'cw')}`); server('case 2, after the move')
    if (!(await paths()).includes(`/home/u/${w}/cw`)) return void (log('cases 3 and 4 need a project on the host: not run'), await kill())
    regBroken(true); if (!withoutId('case 3')) { regBroken(false); return void (log('SETUP: no server without an id, cases 3 and 4 not run'), await kill()) } await q.sleep(20000); await ready(); server('case 3, the running app came back to it')
    await step('open the moved project', () => openIt(`/home/u/${w}/cw`)); await step('terminal on the host', async () => { const f = await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);if(!(g().tabsByWorktree[w.id]||[]).length){g().createTab(w.id);await zz(6000)}const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`, { p: `/home/u/${w}/cw` }); await q.type('sleep 54321'); const W = await q.win(); await W.press('Enter', 13); await q.sleep(500); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); W.close(); await q.sleep(3000); return [f, busy()] })
    const e = server('case 3, before the restart'); await quit(); regBroken(false); await start('case 3, start with reg.exe working'); await ready(); await rest(tag, w, e)
  },
  async stopped(tag, w) {
    await begin(tag, w); log('Connect on launch ' + JSON.stringify(await js(`const h=window.api.runtimeEnvironments.wslHosts;await h.setConnectOnLaunch({environmentId:'wsl:qarun',enabled:true});return await h.getConnectOnLaunch()`))); await step('open the C: project', () => openIt(`c:/${w}o`)); await q.sleep(3000); await quit()
    for (let i = 0; i < 4 && q.running().includes('qarun'); i++) await step('stop the distro', () => q.stopDistro('qarun')); await start('case 5, start with the distro stopped'); let seen = false; for (let i = 0; i < 60; i++) { seen ||= q.running().includes('qarun'); await q.sleep(3000) } log(`RESULT case 5: distro seen running in 3 minutes: ${seen}`); await row(tag + '-5'); await kill()
  },
  async load(tag, w, times = 1) {
    const n = cpus().length * times, kids = Array.from({ length: n }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore', windowsHide: true })); log(`${n} busy processes on ${cpus().length} cores`)
    try { await begin(tag, w); await ready(); server('case 6, after Add host under load'); log(`RESULT case 6: moved ${await move('case 6', w, 'cw')}`); server('case 6, after the move') } finally { for (const k of kids) k.kill() } await kill()
  }
}
const busy = () => q.wsl('-d', 'qarun', '-u', 'u', '--', 'pgrep', '-af', '^sleep 54321')
export async function run(...list) { app(); let i = 0; for (const [n, ...a] of list) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n} ${a}`); try { await cases[n]('hi' + id, 'h' + id, ...a) } catch (e) { log(`CASE ${n} THREW ${e.stack}`); regBroken(false); try { await q.killApp() } catch {} } } regBroken(false); process.exit(0) }
