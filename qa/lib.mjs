import { createServer } from 'node:net'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const here = dirname(fileURLToPath(import.meta.url))
export let root = process.env.GITHUB_WORKSPACE
export const setRoot = (r) => { root = r }
export const tmp = process.env.RUNNER_TEMP
export const out = process.env.QA_OUT
mkdirSync(out, { recursive: true })
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const log = (m) => { const l = `${new Date().toISOString().slice(11, 23)} ${globalThis.OLD_LABEL ? String(m).replaceAll('v1.4.323', globalThis.OLD_LABEL) : m}`; console.log(l); appendFileSync(join(out, 'log.txt'), l + '\n') }
export const sh = (file, args, ms = 60000) => { const r = spawnSync(file, args, { encoding: 'utf8', timeout: ms, windowsHide: true, env: { ...process.env, WSL_UTF8: '1' } }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() + (r.error ? ` [${r.error.code}]` : '') + (r.status ? ` [exit ${r.status}]` : '') }
export const wsl = (...a) => sh('wsl.exe', a)
export const ps = (c, ms) => sh('pwsh', ['-NoProfile', '-Command', c], ms)
export const cmd = (c, ms) => sh('cmd.exe', ['/d', '/c', c], ms)
export const running = () => wsl('--list', '--running', '--quiet').split(/\r?\n/).map((s) => s.trim()).filter((s) => /^qa\w+$/.test(s)).sort().join(',')
export const wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`
export const guest = (d, script, ...a) => wsl('-d', d, '-u', 'u', '--', 'bash', wp(join(here, script)), ...a)
export async function step(name, fn, max = 1800) {
  const r0 = running(), seen = new Set(), t = Date.now()
  const iv = setInterval(() => seen.add(running()), 1500)
  let v; try { v = await fn() } catch (e) { v = 'THREW ' + (e.stack || e) }
  clearInterval(iv); const ms = Date.now() - t; await sleep(2000)
  const during = [...seen].filter((x) => x !== r0).map((x) => `[${x}]`).join(' ')
  log(`STEP ${name} | running before=[${r0}] after=[${running()}]${during ? ' also seen=' + during : ''} | ${ms}ms | ${(typeof v === 'string' ? v : JSON.stringify(v) ?? '').slice(0, max)}`)
  return v
}
export function hold(d) { spawn('wsl.exe', ['-d', d, '--', 'sleep', 'infinity'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); execFileSync('ping', ['-n', '4', '127.0.0.1']) }
// a leftover child can keep the old port, so every start takes a new pair
// `./lib.mjs?second` is a second copy of this file with an app of its own, for a paired computer
const who = new URL(import.meta.url).search.slice(1), portFile = join(tmp, `app${who}.port`), pidFile = join(tmp, `app${who}.pid`)
export let CDP = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8')) : 9881, INSP = CDP + 1
export const bin = join(tmp, 'stand-in'), agentLog = join(bin, 'claude-stand-in.jsonl.turns.log')
export function buildAgent() { mkdirSync(bin, { recursive: true }); return sh(join(root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', join(here, 'stand-in-claude.cjs'), '--outfile', join(bin, 'claude.exe')], 120000).slice(-200) + ' version: ' + sh(join(bin, 'claude.exe'), ['--version']) }
let n = 0
const free = (p) => new Promise((r) => { const s = createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))) })
/** the process that listens on the page's test port */
export const portOwner = () => Number(ps(`(Get-NetTCPConnection -State Listen -LocalPort ${CDP} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`).trim()) || null
export async function startApp(tag = 'a', extra = {}) {
  const h = join(tmp, `home-${tag}`), ud = join(tmp, `ud-${tag}`)
  for (const d of ['AppData/Roaming', 'AppData/Local', '.claude', '.codex']) mkdirSync(join(h, d), { recursive: true })
  dropFocus(); mkdirSync(ud, { recursive: true }); writeFileSync(join(h, '.gitconfig'), '[user]\n\tname = qa\n\temail = qa@example.invalid\n')
  for (let i = 0; i < 20; i++) { CDP = 20000 + Math.floor(Math.random() * 20000); INSP = CDP + 1; if (await free(CDP) && await free(INSP)) break; log(`test port ${CDP} is taken: ${sh('cmd', ['/c', `netstat -ano | findstr :${CDP}`])}`) } writeFileSync(portFile, String(CDP))
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|GITHUB_|ACTIONS_|RUNNER_|QA_|CI$|NODE_OPTIONS$|WSL_UTF8$|WSLENV$|GH_|PATH$)/i.test(k)) env[k] = v
  Object.assign(env, { PATH: `${bin};${process.env.PATH}`, USERPROFILE: h, HOME: h, APPDATA: join(h, 'AppData/Roaming'), LOCALAPPDATA: join(h, 'AppData/Local'), CLAUDE_CONFIG_DIR: join(h, '.claude'), CODEX_HOME: join(h, '.codex'), ORCA_BACKGROUND_LAUNCH: '1' }, globalThis.START_HOOK?.(extra) ?? extra)
  const f = openSync(join(out, `app-${tag}-${Date.now()}.log`), 'a')
  const P = globalThis.PACKED_EXE, exe = P ?? join(root, 'node_modules/electron/dist/electron.exe'), args = [...(P ? [`--log-net-log=${join(tmp, `net-${Date.now()}.json`)}`] : [...(env.QA_PRELOAD ? ['-r', env.QA_PRELOAD] : []), root]), `--remote-debugging-port=${CDP}`, ...(env.QA_NO_INSPECT ? [] : [`--inspect=${INSP}`]), `--user-data-dir=${ud}`, ...(globalThis.EXTRA_ARGS ?? [])]
  let p; if (env.QA_WMI) { const cmd = join(tmp, `start-${tag}.cmd`); writeFileSync(cmd, ['@echo off', ...Object.entries(env).map(([k, v]) => `set "${k}=${String(v).replaceAll('%', '%%')}"`), `cd /d "${root}"`, `start "" "${exe}" ${args.map((x) => `"${x}"`).join(' ')}`].join('\r\n')); log('started by Windows: ' + ps(`(Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /d /c "${cmd}"'}).ReturnValue`)); p = { pid: 0, exitCode: null, unref() {} } }
  else p = spawn(exe, args, { cwd: P ? dirname(P) : root, env, detached: true, stdio: ['ignore', f, f] })
  p.unref(); writeFileSync(pidFile, String(p.pid))
  const end = Date.now() + 120000; while (Date.now() < end) { try { const l = await (await fetch(`http://127.0.0.1:${CDP}/json/list`, { signal: AbortSignal.timeout(4000) })).json(); if (l.some((x) => x.type === 'page' && /index\.html/.test(x.url))) { if (wanted) await Promise.race([pageFocus(true).catch((e) => { dropFocus(); return e.message }), sleep(10000)]); if (!p.pid) { p.pid = portOwner(); writeFileSync(pidFile, String(p.pid)) } await globalThis.PAGE_UP?.(); await sleep(6000); if (wanted) log(await pageFocus(true).catch((e) => 'page focus FAILED ' + e.message)); return `page up pid=${p.pid}` } } catch {} if (p.exitCode !== null) return `EXITED ${p.exitCode}`; await sleep(1000) }
  log('NO PAGE: ' + sh('cmd', ['/c', `tasklist /FI "PID eq ${p.pid}" & netstat -ano | findstr ":${CDP} :${INSP}"`])); try { log('main process answers: ' + JSON.stringify(await mainJs(`return [process.uptime(),require('electron').BrowserWindow.getAllWindows().length]`))) } catch (e) { log('main process does not answer: ' + e) }
  return 'NO PAGE'
}
// focus emulation lives as long as the CDP session that asked for it, so that session stays open
let kept = null
export async function pageFocus(on) { kept ??= await page(); const r = await kept.send('Emulation.setFocusEmulationEnabled', { enabled: on }); return `page focus ${on ? 'on' : 'off'}${r.error ? ' ' + JSON.stringify(r.error) : ''}, hasFocus ${await js('return document.hasFocus()')}` }
/** slows the window's processor n times; 1 = off */
export async function slowWindow(n) { kept ??= await page(); const r = await kept.send('Emulation.setCPUThrottlingRate', { rate: n }); return `window slowed ${n} times${r.error ? ' ' + JSON.stringify(r.error) : ''}` }
export const usePort = (p) => { dropFocus(); CDP = p }
export const dropFocus = () => { kept?.close(); kept = null }
// a hidden window never has focus, and then a hidden editor keeps receiving the typing; every start gives the page focus unless a case opts out
let wanted = true
export const wantFocus = (v) => { wanted = v }
// what every window shows, and system message boxes, while Orca is still open after Quit
export async function openAfterQuit(t) {
  const w = (p, ms = 8000) => Promise.race([p.catch((e) => 'does not answer: ' + e.message), sleep(ms).then(() => 'no answer in 8 s')])
  log(`STILL OPEN ${t} s after Quit, windows: ` + JSON.stringify(await w(mainJs(`return [require('electron').BrowserWindow.getAllWindows().map(w=>[w.id,w.getTitle(),w.isVisible()]),globalThis.__qaBoxes||[]]`))))
  log(`STILL OPEN ${t} s, on screen: ` + JSON.stringify(await w(eachWindow(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,600))`))))
  await w(shot(`after-quit-${t}s-main-${Date.now()}`)); const X = await w(win('*')); if (X?.send) { const r = await w(X.send('Page.captureScreenshot', { format: 'png' })); if (r?.result?.data) writeFileSync(join(out, `after-quit-${t}s-second-${Date.now()}.png`), Buffer.from(r.result.data, 'base64')); X.close() }
}
export async function quitApp() {
  const pid = readFileSync(pidFile, 'utf8'); const alive = () => sh('tasklist', ['/FI', `PID eq ${pid}`]).includes(pid)
  await Promise.race([mainJs(`const e=require('electron');if(!globalThis.__qaBoxes){globalThis.__qaBoxes=[];for(const k of ['showMessageBox','showMessageBoxSync']){const f=e.dialog[k].bind(e.dialog);e.dialog[k]=(...a)=>{const o=a.at(-1);globalThis.__qaBoxes.push([k,o?.message,o?.detail,o?.buttons]);return f(...a)}}}setTimeout(()=>e.app.quit(),200);return 'quit'`).catch(() => {}), sleep(5000)])
  const t0 = Date.now(); let said = 0; while (Date.now() - t0 < 44000) { const s = (Date.now() - t0) / 1000; if (!alive()) return `quit cleanly after ${Math.round(s)}s`; if (s > [8, 40][said]) await openAfterQuit([8, 40][said++]); await sleep(1000) }
  return 'forced: ' + sh('taskkill', ['/PID', pid, '/T', '/F'])
}
async function session(port, pick) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(8000) })).json(); const t = pick(list); if (!t) throw new Error('no target')
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  const w = new Map(); let id = 0; ws.onmessage = (m) => { const d = JSON.parse(m.data); w.get(d.id)?.(d) }
  // a window that closes answers nothing more; without this node ends with the call still open
  const lost = new Set(); ws.onclose = () => { for (const j of lost) j(new Error('the window closed')) }
  return { send: (method, params = {}) => new Promise((r, j) => { if (ws.readyState > 1) return j(new Error('the window closed')); lost.add(j); const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => j(new Error(`${method} timed out`)), 300000).unref() }), close: () => ws.close() }
}
// the main window, also when a second one is open
export async function page(tries = 40) {
  const l = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`, { signal: AbortSignal.timeout(8000) })).json()).filter((x) => x.type === 'page' && /index\.html/.test(x.url))
  if (!l.length && tries) { await sleep(500); return page(tries - 1) }
  if (l.length < 2) return session(CDP, (a) => a.find((x) => x.type === 'page' && /index\.html/.test(x.url)))
  for (const t of l) { const s = await session(CDP, (a) => a.find((x) => x.id === t.id)); const r = await s.send('Runtime.evaluate', { expression: 'window.api?.ownership?.windowKey', returnByValue: true }); if (r.result?.result?.value === 'main') return s; s.close() }
  throw new Error('no main window')
}
async function evalIn(s, pre, body) { try { const r = await s.send('Runtime.evaluate', { expression: `(async()=>{${pre}try{${body}\n}catch(e){return 'ERR '+String(e?.stack||e).slice(0,900)}})()`, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? null } finally { s.close() } }
// a released build has no window.__store: the same store is an export of one of the window's own modules, which are loaded already
const FIND = `if(!window.__store){for(const u of [...document.querySelectorAll('script[type=module][src],link[rel=modulepreload]')].map(e=>e.src||e.href)){let m;try{m=await import(u)}catch{continue}for(const v of Object.values(m)){try{if(typeof v==='function'&&typeof v.getState==='function'&&v.getState()?.worktreesByRepo){window.__store=v;break}}catch{}}if(window.__store)break}}`
const PRE = `${FIND}const S=window.__store;const g=()=>S.getState();const zz=n=>new Promise(r=>setTimeout(r,n));const e0={bubbles:true,cancelable:true,button:0,pointerId:1,pointerType:'mouse'};
const pd=el=>{el.dispatchEvent(new PointerEvent('pointerdown',e0));el.dispatchEvent(new MouseEvent('mousedown',e0));el.dispatchEvent(new PointerEvent('pointerup',e0));el.dispatchEvent(new MouseEvent('mouseup',e0));el.click()};
const pop=()=>[...document.querySelectorAll('[role=listbox],[role=menu],[role=dialog],[data-radix-popper-content-wrapper],[cmdk-list]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400));
const composer=()=>[...document.querySelectorAll('.ProseMirror')].find(e=>e.offsetParent);const A=JSON.parse(ARGS);`
export const js = async (body, args = {}) => evalIn(await page(), PRE.replace('ARGS', () => JSON.stringify(JSON.stringify(args))), body)
export const mainJs = async (body) => evalIn(await session(INSP, (l) => l[0]), 'const require=process.mainModule?.require??globalThis.require;', body)
export async function shot(name) { const s = await page(); try { const r = await Promise.race([s.send('Page.captureScreenshot', { format: 'png' }), sleep(15000)]); if (!r) return `${name}: no screenshot in 15 s`; writeFileSync(join(out, name + '.png'), Buffer.from(r.result.data, 'base64')); return name + '.png' } finally { s.close() } }
/** real mouse click at the point a page expression returns */
export async function click(find, args = {}) {
  const p = await js(`${find}`, args); if (!Array.isArray(p)) return `NOT FOUND ${JSON.stringify(p)}`
  const s = await page(); try { const [x, y] = p; for (const [type, c] of [['mouseMoved', 0], ['mousePressed', 1], ['mouseReleased', 1]]) await s.send('Input.dispatchMouseEvent', { type, x, y, button: c ? 'left' : 'none', clickCount: c }); return `clicked ${Math.round(x)},${Math.round(y)}` } finally { s.close() }
}
/** moves the real mouse there and leaves it */
export async function hover(find, args = {}) { const p = await js(`${find}`, args); if (!Array.isArray(p)) return `NOT FOUND ${JSON.stringify(p)}`; const s = await page(); try { for (const d of [-6, 0]) await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0] + d, y: p[1], button: 'none' }); return `mouse at ${Math.round(p[0])},${Math.round(p[1])}` } finally { s.close() } }
export const rect = (sel) => `const e=${sel};if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`
export async function esc() { const s = await page(); for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); s.close(); await sleep(500) }

export const addProject = (path, kind) => js(`const r=await g().addRepoPath(A.path,A.kind);if(!r)return 'NO REPO '+[...document.querySelectorAll('[data-sonner-toast],[role=dialog]')].map(e=>e.innerText);for(let i=0;i<40&&!(g().worktreesByRepo[r.id]||[]).length;i++){await g().fetchWorktrees(r.id).catch(()=>{});await zz(500)}const u=await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});return {id:r.id,path:r.path,kind:r.kind,host:r.executionHostId||'local',wt:(g().worktreesByRepo[r.id]||[]).map(w=>w.id),u:!!u}`, { path, kind })
export const openWorkspace = (repo) => js(`const w=(g().worktreesByRepo[A.repo]||[])[0];if(!w)return 'NO WORKTREE';g().setActiveWorktree(w.id);await zz(4000);return w.id`, { repo })
/** new chat through the new-tab card, the way a user does it */
export async function newChat(prompt) {
  const o = []
  o.push(await click(rect(`document.querySelector('button[aria-label="New tab"]')`))); await sleep(1500)
  o.push(await click(`const e=[...document.querySelectorAll('*')].find(b=>b.children.length<4&&b.innerText&&b.innerText.trim()==='Claude'&&b.closest('[role=menu],[role=dialog],[role=listbox],[data-radix-popper-content-wrapper]')&&b.offsetParent);if(!e)return pop();const r=e.getBoundingClientRect();return [r.x+r.width-12,r.y+r.height/2]`)); await sleep(2000)
  if (o.at(-1).includes?.('NaN')) { await sleep(2500); o.push(await click(`const e=[...document.querySelectorAll('*')].find(b=>b.children.length<4&&b.innerText&&b.innerText.trim()==='Claude'&&b.closest('[role=menu],[role=dialog],[role=listbox],[data-radix-popper-content-wrapper]')&&b.offsetParent);if(!e)return pop();const r=e.getBoundingClientRect();return [r.x+r.width-12,r.y+r.height/2]`)); await sleep(2000) }
  o.push(await js(`const c=document.querySelector('[data-agent-launch-card]');if(!c)return 'NOCARD '+JSON.stringify(pop());const e=c.querySelector('[contenteditable=true]');e.focus();document.execCommand('insertText',false,A.prompt);await zz(700);const b=[...c.querySelectorAll('button')].find(b=>/^(Launch )?[Cc]hat/.test(b.innerText.trim()));if(!b)return 'NOCHAT '+c.innerText;b.click();await zz(7000);return {tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label]),tail:document.body.innerText.slice(-300)}`, { prompt }))
  return o
}
export const say = (text, wait = 6000) => js(`const c=composer();if(!c)return 'NO COMPOSER '+document.body.innerText.slice(-400);c.editor.commands.clearContent();c.editor.commands.insertContent(A.text);await zz(500);let q=c,sb;for(let i=0;i<10&&!sb;i++){q=q.parentElement;sb=[...q.querySelectorAll('button')].find(b=>/^Send/.test(b.getAttribute('aria-label')||''))}if(!sb)return 'NO SEND';const dis=sb.disabled;sb.click();await zz(A.wait);const b=document.body.innerText;return {disabled:dis,remember:(b.match(/I remember [^\\n]*/g)||[]).slice(-1),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,300)),tail:b.slice(-250)}`, { text, wait })
export const rewind = (text) => js(`const all=[...document.querySelectorAll('button[aria-label*="ewind"]')];const near=b=>{let q=b;for(let i=0;i<8&&q;i++){q=q.parentElement;if(q&&/edit-|turn-/.test(q.innerText))return q.innerText}return ''};const b=all.find(b=>near(b).includes(A.text)&&!near(b).includes('Finished'))||all.find(b=>near(b).includes(A.text));if(!b)return ['NOBUTTON',all.map(b=>near(b).slice(0,60))];b.click();let d;for(let i=0;i<40;i++){await zz(250);d=[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find(x=>/ewind/.test(x.innerText));if(d&&!/hecking|oading/.test(d.innerText))break}if(!d)return 'NODIALOG';await zz(1500);const cb=d.querySelector('[role=checkbox],input[type=checkbox]');const st=()=>cb?(cb.getAttribute('aria-checked')||String(cb.checked)):'none';const was=st();if(cb&&!cb.disabled&&was!=='true')cb.click();await zz(400);const go=[...d.querySelectorAll('button')].filter(b=>/ewind|estore/.test(b.innerText)).pop();const o={dialog:d.innerText.replace(/\\n+/g,' | ').slice(0,900),files:was+'>'+st(),dis:cb?.disabled,pressed:go?.innerText};go?.click();await zz(7000);return {...o,left:[...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].map(e=>e.innerText.slice(0,400)),composer:composer()?.innerText}`, { text })
export const moved = () => js(`const T=Object.entries(g().unifiedTabsByWorktree).filter(([k,v])=>v.length);return {hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),section:[...document.querySelectorAll('[data-testid=wsl-moved-project]')].map(p=>[p.querySelector('.font-semibold').innerText,[...p.querySelectorAll('[data-testid=wsl-moved-chat]')].map(c=>c.innerText.replace(/\\n+/g,' '))]),tabs:T.map(([k,v])=>[k.slice(-34),v.map(t=>t.contentType+':'+t.label)])}`)
export const openMoved = (name, row = 0) => js(`const tg=document.querySelector('[data-testid=wsl-moved-toggle]');if(tg&&!document.querySelector('[data-testid=wsl-moved-project]')){tg.click();await zz(1000)}const p=[...document.querySelectorAll('[data-testid=wsl-moved-project]')].find(e=>e.querySelector('.font-semibold').innerText===A.name);if(!p)return 'NO PROJECT ROW '+[...document.querySelectorAll('[data-testid=wsl-moved-project]')].map(e=>e.innerText);const r=p.querySelectorAll('[data-testid=wsl-moved-chat]')[A.row];if(!r)return 'NO CHAT ROW';r.click();await zz(5000);const b=document.body.innerText;return {row:r.innerText,cantFind:/can.t find this chat/i.test(b),shown:[...new Set(b.match(/(turn-1 edit-\\w+$|Finished turn-1[^\\n]*)/gm)||[])].slice(-3),composer:!!composer(),rewindButtons:document.querySelectorAll('button[aria-label*="ewind"]').length}`, { name, row })
export const addHost = (distro) => js(`await g().updateSettings({experimentalWslHosts:true});await zz(2500);const t=Date.now();const r=await window.api.runtimeEnvironments.wslHosts.add({distro:A.distro,startIfStopped:true}).catch(e=>String(e.message));let st;for(let i=0;i<100;i++){st=await window.api.runtimeEnvironments.wslHosts.getStatuses();if(st.some(x=>x.distro===A.distro&&x.state==='ready'))break;await zz(2000)}const ms=Date.now()-t;g().setRuntimeEnvironments(await window.api.runtimeEnvironments.list());await g().readRuntimeHostStatusSnapshots?.();return {ms,r,st}`, { distro })
/** the manual "Move projects" dialog; every offered project stays ticked */
export async function moveAll(distro, onScreen = false) {
  const born = await js('return performance.timeOrigin'); let over = false; const reloaded = (async () => { while (!over) { await sleep(1000); try { const b = await Promise.race([js('return performance.timeOrigin'), sleep(4000)]); if (typeof b === 'number' && b !== born) return 'window reloaded' } catch {} } })()
  await js(`delete sessionStorage.__qaMove;return 1`)
  let o = await Promise.race([reloaded, js(`const dlg=()=>[...document.querySelectorAll('[role=dialog]')].find(x=>/Move project|Move .* to the/.test(x.innerText));if(A.onScreen){const b=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.getBoundingClientRect().right<330&&/^Move/.test(b.innerText.trim()));if(!b)return 'NO MOVE BUTTON IN THE SIDEBAR';b.click()}else{g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(2500);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for '+A.distro));if(!b0)return 'NO MENU BUTTON '+document.querySelector('[data-settings-section="wsl-hosts"]')?.innerText;b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);const m0=[...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText));if(!m0)return 'NO ITEM '+pop();m0.dispatchEvent(new PointerEvent('pointerdown',e0));m0.dispatchEvent(new PointerEvent('pointerup',e0));if(document.querySelector('[role=menu]'))m0.click()}await zz(6000);for(let i=0;i<80&&/Checking/.test(dlg()?.innerText||'');i++)await zz(500);if(!dlg())return 'NO DIALOG';for(const cb of dlg().querySelectorAll('[role=checkbox]'))if(cb.getAttribute('aria-checked')!=='true'){pd(cb);await zz(600)}for(let i=0;i<80&&/Checking/.test(dlg()?.innerText||'');i++)await zz(500);await zz(800);const before=dlg().innerText.replace(/\\n+/g,' | ');const b=[...dlg().querySelectorAll('button')].find(b=>/^Move/.test(b.innerText));if(!b||b.disabled)return {before,noButton:true};const t0=Date.now(),seen=[],keep=()=>{try{sessionStorage.__qaMove=JSON.stringify({before,t0,seen:seen.slice(-12)})}catch{}};keep();pd(b);let last='';while(Date.now()-t0<240000){await zz(300);const t=(dlg()||document.querySelector('[role=dialog]'))?.innerText||'(closed)';if(t!==last){seen.push([Date.now()-t0,t.replace(/\\n+/g,' | ').slice(-300)]);last=t;keep()}if(document.querySelector('[data-testid=wsl-move-result]')||t==='(closed)')break}await zz(1500);return {before,t0,seen:seen.slice(-12),result:document.querySelector('[data-testid=wsl-move-result]')?.innerText,toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(x=>x.innerText)}`, { distro, onScreen })]); over = true
  for (let i = 0; i < 40; i++) { try { if (await js('return !!g()&&g().repos.length>0')) break } catch {} await sleep(1000) } // the window reloads after a move
  if (!o || o === 'window reloaded') { const k = await js(`return sessionStorage.__qaMove??null`).catch(() => null); if (k) o = { ...JSON.parse(k), reloaded: true } } // the page that was read is gone
  await sleep(3000); const after = await js(`return [...document.querySelectorAll('[role=dialog],[data-sonner-toast],[data-testid=wsl-move-result]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,900))`)
  await shot('move-' + ++n); return { o, after }
}
export const leaveSettings = async () => { await js(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^(Done|Close)$/.test(b.innerText.trim()))?.click();await zz(800);g().setActiveView('terminal');await zz(1500);return g().activeView`) }
/** "/", "@", model picker (real click), MCP tray in the chat on screen */
export async function menus() {
  const o = {}
  const type = (t) => js(`const c=composer();if(!c)return 'NO COMPOSER';c.focus();c.editor.commands.clearContent();c.editor.commands.focus();c.editor.commands.insertContent(A.t);await zz(3500);return pop()`, { t })
  o.slash = await type('/'); o.at = await type('@a'); await js(`composer()?.editor.commands.clearContent();return 1`)
  return o
}
export async function picker() {
  const a = await click(rect(`[...document.querySelectorAll('button')].find(b=>/, Claude$/.test(b.getAttribute('aria-label')||'')&&b.offsetParent)`)); await sleep(5000)
  const p = await js('return pop()'); await esc(); return [a, p]
}
export const snap = (...ds) => ds.map((d) => running().split(',').includes(d) ? guest(d, 'guest-snap.sh', d) : `${d} not running`).join('\n')
export const agentTail = (k = 8) => existsSync(agentLog) ? readFileSync(agentLog, 'utf8').trim().split('\n').slice(-k).join('\n') : '(no stand-in log)'

export const removeProject = (name) => js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));if(!r)return 'none';const v=await (g().removeProject||g().removeRepo)(r.id,{hostId:r.executionHostId??'local',errorFeedback:'toast'});return [r.path,v,g().repos.map(x=>x.path)]`, { name })
export const setBridge = (on) => js(`await g().updateSettings({experimentalWslHosts:A.on});await zz(2500);return g().settings.experimentalWslHosts`, { on })
export async function stopDistro(d) { const r = wsl('--terminate', d); for (let i = 0; i < 20; i++) { await sleep(1000) } return `${r} | 20 s later running=[${running()}]` }
export const unmap = (l) => cmd(`subst ${l}: /d & net use ${l}: /delete /y`)
export const buildOpencode = () => sh(join(root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', join(here, 'stand-in-opencode.cjs'), '--outfile', join(bin, 'opencode.exe')], 120000).slice(-120) + ' version: ' + sh(join(bin, 'opencode.exe'), ['--version'])
export const opencodeLog = () => existsSync(join(bin, 'opencode.log')) ? readFileSync(join(bin, 'opencode.log'), 'utf8').trim() : '(never called)'
export const winSnap = () => ps("Get-ChildItem C:\\decoy\\home\\u\\w4 -Directory | % { \"win $($_.Name): $((Get-ChildItem $_ -Name) -join ' ') | a.txt=$((Get-Content \"$_\\a.txt\") -join ',')\" }")
export const allSnap = () => 'files\n' + snap('qarun', 'qastop') + '\n' + winSnap()
export const letter = (l = 'R') => sh('pwsh', ['-NoProfile', '-File', join(here, 'letters.ps1'), l]) + ' | net use: ' + cmd('net use').split(/\r?\n/).filter((x) => /[A-Z]:/.test(x)).join(' ; ') + ' | subst: ' + cmd('subst')
export async function clear(l) { const o = []; for (let i = 0; i < 6; i++) { const r = cmd(`net use ${l}: /delete /y`).replace(/\s+/g, ' '); o.push(r); if (/2250/.test(r)) break } o.push(cmd(`subst ${l}: /d`)); return o }
export async function killApp() { const pid = readFileSync(pidFile, 'utf8'); return sh('taskkill', ['/PID', pid, '/T', '/F']) }
/** remove a mapped letter the way a script or Explorer does (WNetCancelConnection2), until Windows lists none */
export function dropLetter(l) { return ps(`$w=New-Object -ComObject WScript.Network; for($i=0;$i -lt 6;$i++){ try{ $w.RemoveNetworkDrive('${l}:',$true,$true); 'removed' }catch{ $_.Exception.Message.Trim(); break } }`) + ' | ' + cmd(`subst ${l}: /d`) }
/** app log lines since the newest start */
export const agentLogAll = () => readFileSync(agentLog, 'utf8').trim().split('\n')
export async function projects(P) { const o = {}; for (const [n, path, kind, chat = true] of P) { const r = await step(`add ${n}`, () => addProject(path, kind), 500); o[n] = r?.id; if (!r?.id) { await shot('add-' + n); continue } await step(`open ${n}`, () => openWorkspace(r.id)); if (chat) { await step(`chat ${n}`, () => newChat('turn-1 edit-1'), 500); await step(`say ${n}`, () => say('turn-1 edit-2'), 300) } } return o }
export const basics = () => js("await g().updateSettings({experimentalWslHosts:false,checkAgentCliUpdates:false,agentCliUpdateMode:'off',...(A.old?{experimentalUnifiedSidebar:false}:{})});await zz(1000);[...document.querySelectorAll('button')].find(b=>/^Got it$/.test(b.innerText))?.click();return 'ok'", { old: !globalThis.NEW_SIDEBAR })
export async function type(text) { const s = await page(); await s.send('Input.insertText', { text }); s.close(); await sleep(1500); return 'typed' }
export async function ctrl(key, vk) { const s = await page(); for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: vk, modifiers: 2 }); s.close() }

/** dev builds keep their state under the test home, whatever --user-data-dir says */
// a packaged build takes the folder from --user-data-dir
export const dataDir = (tag) => globalThis.PACKED_EXE ? join(tmp, `ud-${tag}`) : join(tmp, `home-${tag}`, 'AppData', 'Roaming')
export function stateFiles(tag) { const o = []; const walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) { if (!/cache|gpu|blob|indexeddb|^logs$|crashpad/i.test(e.name)) walk(f) } else if (/\.(json|jsonl|sqlite|db)$|-wal$|history/i.test(e.name)) o.push(f) } }; walk(dataDir(tag)); return o }

/** runs a page body in every Orca window */
export async function eachWindow(body) {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`, { signal: AbortSignal.timeout(8000) })).json(), o = []
  for (const t of list.filter((x) => x.type === 'page' && /index\.html/.test(x.url))) { const s = await session(CDP, (l) => l.find((x) => x.id === t.id)); o.push(await evalIn(s, PRE.replace('ARGS', () => JSON.stringify('{}')), `return [window.api?.ownership?.windowKey, await (async()=>{${body}})()]`)) }
  return o
}
/** one CDP connection to the window with this ownership key; `ev` runs a page expression, `key` types one character */
export async function win(key = 'main') {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`, { signal: AbortSignal.timeout(8000) })).json()
  for (const t of list.filter((x) => x.type === 'page' && /index\.html/.test(x.url))) {
    const s = await session(CDP, (l) => l.find((x) => x.id === t.id)), raw = async (e) => { const r = await s.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? null }
    const k = await raw('window.api?.ownership?.windowKey')
    if (key === '*' ? k !== 'main' : k === key) { if (wanted) await s.send('Emulation.setFocusEmulationEnabled', { enabled: true }); return { windowKey: k, close: () => s.close(), raw, send: s.send, ev: (body, args = {}) => raw(`(async()=>{${PRE.replace('ARGS', () => JSON.stringify(JSON.stringify(args)))}try{${body}\n}catch(e){return 'ERR '+String(e?.stack||e).slice(0,600)}})()`), char: (c) => s.send('Input.dispatchKeyEvent', { type: 'char', text: c, unmodifiedText: c, key: c }), down: (c) => s.send('Input.dispatchKeyEvent', { type: 'keyDown', text: c, unmodifiedText: c, key: c, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) }), press: async (k, vk, modifiers = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers }) }, clickAt: async ([x, y]) => { for (const [type, c] of [['mouseMoved', 0], ['mousePressed', 1], ['mouseReleased', 1]]) await s.send('Input.dispatchMouseEvent', { type, x, y, button: c ? 'left' : 'none', clickCount: c }) } } }
    s.close()
  }
  return null
}

/** what went wrong in the main window since it loaded: the inspector repeats stored exceptions and console errors to a new session. `seen` says that a planted rejection was found, so an empty list means something */
export async function windowErrors() {
  await js(`Promise.reject(new Error('QA-PLANTED'));await zz(300);return 1`); const l = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`, { signal: AbortSignal.timeout(8000) })).json()).filter((x) => x.type === 'page' && /index\.html/.test(x.url)), o = []
  for (const t of l) { const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j }); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') { const e = d.params.exceptionDetails; o.push('EXCEPTION ' + (e.exception?.description ?? e.text).slice(0, 500)) } else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') o.push('console.error ' + d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)) }; ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' })); await sleep(2500); ws.close() }
  return { seen: o.some((x) => x.includes('QA-PLANTED')), errors: [...new Set(o.filter((x) => !x.includes('QA-PLANTED')))] }
}
