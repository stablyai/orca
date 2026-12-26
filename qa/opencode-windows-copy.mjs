// #83067: resuming an OpenCode 2 session on a WSL host must not start the OpenCode of Windows. Both programs are stand-in scripts, the session is a made-up database
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostButton, ready } from './bridge-drop.mjs'
import { bash } from './account-switch.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, tag = 'ocwin', w = 'ocwin1', CWD = `/home/u/${w}/cw`, WIN = 'C:\\qa-oc', TITLE = 'QA kept session', SES = 'ses_qa0000000000000000000001'
const winLog = () => existsSync(`${WIN}\\win.log`) ? readFileSync(`${WIN}\\win.log`, 'utf8').trim().split('\n').filter(Boolean) : [], linLog = () => bash('u', 'cat /opt/qa-agent/oc.log 2>/dev/null').split('\n').filter(Boolean)
const script = (log, name) => `#!/bin/sh\necho "$(date +%T) $*" >> ${log}\ncase "$*" in *--version*|"") [ $# -gt 0 ] && { echo 2.1.0; exit 0; };; esac\ncase "$*" in *${SES}*) echo "STAND-IN ${name} $*"; sleep 600;; *) echo 2.1.0;; esac\n`
async function rightClick(find) { const p = await js(find); if (!Array.isArray(p)) return 'NOT FOUND'; const s = await q.page(); for (const [type, c] of [['mouseMoved', 0], ['mousePressed', 1], ['mouseReleased', 1]]) await s.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: c ? 'right' : 'none', clickCount: c }); s.close(); return `right-clicked ${p.map(Math.round)}` }
const text = () => js(`return [...document.querySelectorAll('[data-sonner-toast],[role=dialog],[role=alert]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`)
const row = `[...document.querySelectorAll('span,div,p')].filter(e=>e.offsetParent&&e.children.length===0&&e.textContent.includes(${JSON.stringify(TITLE)})).at(-1)`
async function resume(name, copy = false) {
  const w0 = winLog().length, l0 = linLog().length; await openIt(CWD); await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('vault');await zz(5000);return 1`); let seen = false; for (let i = 0; i < 30 && !(seen = await js(`return !!${row}`)); i++) await sleep(2000)
  if (!seen) { await q.shot(`${name}-no-row`); log(`RESULT ${name}: SETUP, the session is not listed; panel: ${(await js(`return document.body.innerText.slice(-900)`)).replace(/\n+/g, ' | ')}`); return }
  const tabs = () => js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.id,t.contentType,t.label])`), t0 = await tabs(); log('tabs before ' + JSON.stringify(t0))
  log(await rightClick(q.rect(row))); await sleep(1500); const items = await js(`return [...document.querySelectorAll('[role=menuitem]')].map(e=>e.innerText.trim())`); log('menu ' + JSON.stringify(items)); await q.shot(`${name}-menu`)
  const c = await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Resume/.test(e.innerText.trim())&&!/Chat/.test(e.innerText)&&e.getAttribute('aria-disabled')!=='true')`)); const said = new Set(); for (let i = 0; i < 25; i++) { for (const t of await text()) said.add(t); await sleep(1000) }
  await q.shot(`${name}-after`); const t1 = await tabs(), fresh = t1.filter(([i]) => !t0.some(([j]) => j === i)), line = await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,700))`); log(`RESULT ${name}, new tabs ${JSON.stringify(fresh)}; terminal on screen ${JSON.stringify(line)}`); const winNew = winLog().slice(w0), linNew = linLog().slice(l0), started = (l) => l.filter((x) => x.includes(SES))
  log(`RESULT ${name}: ${c}; messages ${JSON.stringify([...said]).slice(0, 900)}; Windows copy opened the session ${started(winNew).length} times, distro copy ${started(linNew).length} times; all calls Windows ${JSON.stringify(winNew)} distro ${JSON.stringify(linNew)}`)
  if (copy) { await q.mainJs(`require('electron').clipboard.writeText('nothing copied');return 1`); await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('vault');await zz(3000);return 1`); log(await rightClick(q.rect(row))); await sleep(1500); const k = await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Copy Resume Command/.test(e.innerText.trim()))`)); let c; for (let i = 0; i < 20; i++) { c = await q.mainJs(`return require('electron').clipboard.readText()`); if (c !== 'nothing copied') break; await sleep(500) } await q.shot(`${name}-copied`); log(`RESULT ${name}, Copy Resume Command: ${k}; copied text ${JSON.stringify(c)}; messages ${JSON.stringify(await text())}`) }
}
export async function run() {
  try {
    app(); q.hold('qarun'); mkdirSync(WIN, { recursive: true }); writeFileSync(`${WIN}\\opencode`, script('/mnt/c/qa-oc/win.log', 'WINDOWS')); writeFileSync(`${WIN}\\opencode-distro`, script('/opt/qa-agent/oc.log', 'DISTRO'))
    const now = Date.now(), f = `${WIN}\\opencode.db`; rmSync(f, { force: true }); const db = new DatabaseSync(f)
    db.exec(`create table session_v2(id text primary key,parent_id text,title text,directory text,agent text,model text,time_created integer,time_updated integer,time_archived integer); create table session_message(id text primary key,session_id text,type text,seq integer,time_created integer,time_updated integer,data text)`)
    db.prepare('insert into session_v2 values(?,null,?,?,?,?,?,?,null)').run(SES, TITLE, CWD, 'build', '{"id":"one","providerID":"fake"}', now - 60000, now - 30000); db.prepare('insert into session_message values(?,?,?,?,?,?,?)').run('msg_1', SES, 'user', 1, now - 60000, now - 60000, JSON.stringify({ text: TITLE })); db.prepare('insert into session_message values(?,?,?,?,?,?,?)').run('msg_2', SES, 'assistant', 2, now - 30000, now - 30000, JSON.stringify({ content: [{ type: 'text', text: 'made-up answer' }] })); db.close()
    log(q.guest('qarun', 'guest-811.sh', w, 'unusedoc', '', '')); log(bash('root', 'mkdir -p /opt/qa-agent; chown u /opt/qa-agent; rm -f /usr/local/bin/opencode; ls /usr/local/bin'))
    log('planted ' + bash('u', `mkdir -p ~/.local/share/opencode && cp /mnt/c/qa-oc/opencode.db ~/.local/share/opencode/opencode.db; for f in ~/.profile ~/.bashrc; do sed -i '1i PATH=/mnt/c/qa-oc:$PATH; export PATH' $f 2>/dev/null || echo 'PATH=/mnt/c/qa-oc:$PATH; export PATH' > $f; done; bash -lc 'type -a opencode opencode2; opencode --version; echo $PATH' 2>&1`))
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('add host', () => q.addHost('qarun'), 300); if (!await ready(60)) { log(JSON.stringify(await hostButton())); if (!await ready(90)) throw new Error('SETUP: host not connected'); await q.leaveSettings() }
    await step('add project on the host', () => js(`const r=await g().addRepoPath(A.p,'git',{runtimeEnvironmentId:'wsl:qarun'});await zz(4000);return r&&[r.path,r.executionHostId]`, { p: CWD }))
    log('path of the host server ' + bash('u', `for p in $(pgrep -f orcad); do tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep ^PATH= | cut -c1-300; done | sort | uniq -c`)); await resume('no OpenCode in the distro'.replaceAll(' ', '-'))
    log(bash('root', 'cp /mnt/c/qa-oc/opencode-distro /usr/local/bin/opencode && chmod 755 /usr/local/bin/opencode; ls -l /usr/local/bin/opencode')); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); log(await q.stopDistro('qarun')); q.hold('qarun')
    await step('start again', () => q.startApp(tag, OFF)); await sleep(8000); if (!await ready(30)) { log(JSON.stringify(await hostButton())); await ready(90); await q.leaveSettings() } log('found first ' + bash('u', `bash -lc 'type -a opencode'`)); await resume('OpenCode-in-the-distro-Windows-copy-first', true)
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) }
}
