// #81119: the "Run on Windows" card of a C: project that runs in WSL, with "Keep on C:\" and its own confirm step
import { spawn } from 'node:child_process'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const { step, log, js } = q
const CARD = `document.querySelector('[data-testid=wsl-drive-runtime-ask-project],[data-testid=wsl-drive-host-folder-confirm],[data-testid=wsl-drive-host-folder-added]')`
const card = () => js(`const c=${CARD},a=document.activeElement;return {card:c?.dataset.testid,text:c?.innerText.replace(/\\n+/g,' | ').slice(0,400),buttons:c&&[...c.querySelectorAll('button')].map(b=>[b.innerText,b.disabled]),focus:[a?.tagName,a?.dataset?.testid||a?.innerText?.slice(0,30),String(a?.className||'').slice(0,40)],focusIsCard:!!c&&a===c,focusInTerminal:!!a?.closest?.('.xterm'),hasFocus:document.hasFocus()}`)
const button = (re) => `[...(${CARD}?.querySelectorAll('button')||[])].find(b=>/${re}/.test(b.innerText))`
const until = async (re, ms = 60000) => { let c; for (const t = Date.now(); Date.now() - t < ms; await q.sleep(500)) { c = await card(); if (re.test(JSON.stringify(c))) return c } return { NOT_SEEN: String(re), c } }
const key = async (name, code, vk, text) => { const s = await q.win(); for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode: vk, ...(text && type === 'keyDown' ? { text } : {}) }); s.close() }
async function setup(tag, dir) {
  log(`##### ${tag}`); q.hold('qarun'); q.ps(`New-Item -ItemType Directory -Force C:\\${dir} | Out-Null; Set-Content C:\\${dir}\\a.txt base; git -C C:\\${dir} init -q -b main; git -C C:\\${dir} remote add origin https://example.invalid/x/${dir}.git; git -C C:\\${dir} add -A; git -C C:\\${dir} -c user.name=qa -c user.email=qa@example.invalid commit -qm base`)
  await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); await step('add host', () => q.addHost('qarun'), 300)
  await step('project on C: that runs in WSL', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);const pr=g().projects.find(p=>p.sourceRepoIds?.includes(r.id));const u=await g().updateProject(pr.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().fetchWorktrees(r.id);await zz(1500);g().setActiveView('terminal');g().setActiveWorktree(g().worktreesByRepo[r.id][0].id);await zz(6000);return [r.path,pr.id,u]`, { p: `C:\\${dir}` }))
  const c = await until(/runtime-ask-project/); log('CARD ' + JSON.stringify(c)); if (c.NOT_SEEN) { await q.shot(tag + '-no-card'); throw new Error('card not shown') }
  await q.shot(tag + '-card')
}
const entries = () => js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`)
const toConfirm = async () => { log('Keep on C: ' + await q.click(q.rect(button('^Keep on')))); log('CONFIRM STEP ' + JSON.stringify(await until(/folder-confirm/, 10000))) }
export async function run() {
  app()
  try {
    await setup('kc1', 'keep1')
    log('WHILE IT CHECKS ' + JSON.stringify(await js(`const o=[],see=t=>{const c=${CARD};o.push([Math.round(performance.now()-t0),t,c?.dataset.testid,c&&[...c.querySelectorAll('button')].map(b=>b.innerText+(b.disabled?' [disabled]':''))])},t0=performance.now();const m=new MutationObserver(()=>see('change'));m.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']});${button('^Run on Windows|^Use Windows|Windows$')}?.click();await new Promise(r=>requestAnimationFrame(r));see('frame after the press');for(const re of [/^Keep on/,/^Clone/]){const b=[...(${CARD}?.querySelectorAll('button')||[])].find(b=>re.test(b.innerText));const was=b?.disabled;b?.click();await zz(0);see('pressed '+re+' (disabled '+was+'), dialogs '+document.querySelectorAll('[role=dialog]').length)}await zz(6000);m.disconnect();see('6 s later');return o.filter((x,i)=>!i||JSON.stringify(x.slice(1))!==JSON.stringify(o[i-1].slice(1)))`)))
    await q.shot('kc1-after-check'); log('AFTER THE CHECK ' + JSON.stringify(await card())); log('back: ' + await q.click(q.rect(button('^(Back|Cancel)')))); await q.sleep(1500); log('CARD ' + JSON.stringify(await card()))
    await toConfirm(); await js(`${button('^Confirm')}?.focus();return 1`); log('Confirm has the focus ' + JSON.stringify((await card()).focus)); await key('Enter', 'Enter', 13, '\r'); log('ADDED ' + JSON.stringify(await until(/folder-added/))); await q.sleep(1500); log('A MOMENT LATER ' + JSON.stringify(await card())); await q.shot('kc1-added'); log('entries ' + JSON.stringify(await entries()))
    log('Done: ' + await q.click(q.rect(button('^Done')))); await q.sleep(2500); log('AFTER DONE ' + JSON.stringify(await card()))
  } catch (e) { log('CASE THREW ' + e.stack) } await step('kill', async () => (await q.killApp()).slice(0, 40))
  try {
    await setup('kc2', 'keep2'); await toConfirm()
    const G = spawn('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); G.stdout.on('data', (d) => log('server: ' + String(d).trim())); const server = (s) => G.stdin.write(`pkill -${s} -f [o]rcad; echo "$(date +%T.%N) ${s} $(pgrep -cf [o]rcad) processes"\n`)
    server('STOP'); await q.sleep(1500); await js(`${button('^Confirm')}?.focus();return 1`); await key('Enter', 'Enter', 13, '\r'); await q.sleep(800); log('ADDING ' + JSON.stringify(await card()))
    log('click in the terminal: ' + await q.click(q.rect(`[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`))); await q.sleep(500); log('THEN ' + JSON.stringify(await card())); server('CONT'); log('ADDED ' + JSON.stringify(await until(/folder-added/))); await q.sleep(2000); log('A MOMENT LATER ' + JSON.stringify(await card())); await q.shot('kc2-added'); log('entries ' + JSON.stringify(await entries())); G.kill()
  } catch (e) { log('CASE THREW ' + e.stack) } await step('kill', async () => (await q.killApp()).slice(0, 40)); process.exit(0)
}
