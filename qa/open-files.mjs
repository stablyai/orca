// #83092: Reveal, default app and Open in for files of a WSL host project on a mounted Windows drive. Stand-in editors and a stand-in default app; Explorer is the real one
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostButton, hostProject, ready } from './bridge-drop.mjs'
const { log, js, sleep, step } = q, up = () => q.running().split(',').includes('qarun'), D = 'C:\\qaopen', TOOLS = 'C:\\qatools', CALLS = join(TOOLS, 'editor-calls.log')
const root = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const calls = () => { try { return readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] } }
/** what File Explorer has open and selected, asked from Explorer itself, then its windows are closed */
const explorer = () => q.sh('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=New-Object -ComObject Shell.Application; $o=@($s.Windows() | % { $w=$_; try { $w.Document.Folder.Self.Path + ' >> ' + (@($w.Document.SelectedItems() | % { $_.Path }) -join ' + ') } catch { 'window without a folder' } }); $s.Windows() | % { try { $_.Quit() } catch {} }; $o -join ' || '`], 60000).trim()
const watchMain = () => q.mainJs(`const {shell}=require('electron');if(!globalThis.__qaOpen){globalThis.__qaOpen=[];const a=shell.showItemInFolder.bind(shell),b=shell.openPath.bind(shell);shell.showItemInFolder=(p)=>{globalThis.__qaOpen.push(['reveal',p]);return a(p)};shell.openPath=async(p)=>{const r=await b(p);globalThis.__qaOpen.push(['openPath',p,r]);return r}}return typeof shell.showItemInFolder`)
const asked = () => q.mainJs(`const x=globalThis.__qaOpen||[];globalThis.__qaOpen=[];return x`)
async function acts(t, name, path, editors = true) {
  const host = 'runtime:wsl%3Aqarun', call = (code) => js(`return await (${code}).catch(e=>'ERR '+e.message)`, { path, host }); let at = calls().length
  const r = await call('window.api.shell.openInFileManager(A.path,A.host)'); await sleep(5000); const selected = explorer(); log(`RESULT ${t} | ${name} | Reveal: ${JSON.stringify(r)}, Orca asked for ${JSON.stringify(await asked())}, Explorer shows ${selected || 'nothing'}`)
  const o = await call('window.api.shell.openFilePath(A.path,A.host)'); await sleep(5000); log(`RESULT ${t} | ${name} | default app: ${JSON.stringify(o)}, Orca asked for ${JSON.stringify(await asked())}, started ${calls().slice(at).join(' ') || 'no stand-in'}, Explorer ${explorer() || 'nothing'}`); at = calls().length
  if (editors) for (const id of ['qa-code', 'qa-other', 'qa-args']) { const e = await js(`return await window.api.shell.openInExternalEditor({path:A.path,ownerHostId:A.host,openInApplicationId:A.id}).catch(e=>'ERR '+e.message)`, { path, host, id }); await sleep(3500); log(`RESULT ${t} | ${name} | ${id}: ${JSON.stringify(e)}, ${calls().slice(at).join(' ') || 'NOT STARTED'}`); at = calls().length }
}
/** the distro restarted with this wsl.conf, the host connected again */
async function again(conf) {
  log('wsl.conf ' + root(`cp -n /etc/wsl.conf /etc/wsl.conf.qa 2>/dev/null; { cat /etc/wsl.conf.qa 2>/dev/null; printf '%b' '${conf}'; } > /etc/wsl.conf; cat /etc/wsl.conf`)); log(await q.stopDistro('qarun')); await sleep(5000); q.hold('qarun'); if (!await ready(20)) { log('host button ' + JSON.stringify(await hostButton())?.slice(0, 200)); await q.leaveSettings() } const ok = await ready(90); log(`host ready ${ok}, mounts ` + root('mount | grep -E "drvfs|9p" | cut -c1-120; ls -ld /mnt/c /c 2>&1; wslpath -w /mnt/c 2>&1')); return ok
}
export async function run() {
  app(); q.hold('qarun'); const ed = join(TOOLS, 'editor.exe'); mkdirSync(TOOLS, { recursive: true }); mkdirSync(join(D, 'sub folder'), { recursive: true })
  log('build ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', join(import.meta.dirname, 'stand-in-editor.cjs'), '--outfile', ed], 240000).slice(-150)); for (const n of ['code.exe', 'notepad++.exe', 'defapp.exe']) copyFileSync(ed, join(TOOLS, n))
  for (const a of [['HKCU\\Software\\Classes\\.qatxt', 'qaopen'], ['HKCU\\Software\\Classes\\qaopen\\shell\\open\\command', `${join(TOOLS, 'defapp.exe')} "%1"`]]) log('registry ' + q.sh('reg', ['add', a[0], '/ve', '/d', a[1], '/f']) + q.sh('reg', ['query', a[0], '/ve']))
  for (const [f, x] of [['plain.qatxt', 'on the Windows drive'], ['with space.qatxt', 'on the Windows drive, space'], ['größe-名前.qatxt', 'on the Windows drive, letters'], ['target.qatxt', 'the target of the links'], ['sub folder\\in.qatxt', 'in the folder']]) writeFileSync(join(D, f), x + '\n')
  symlinkSync(`${D}\\target.qatxt`, `${D}\\winlink.qatxt`, 'file'); log('links ' + root(`ln -s target.qatxt /mnt/c/qaopen/wsllink.qatxt; ls -la /mnt/c/qaopen; mkdir -p '/home/u/open here'; echo 'in the Linux home' > '/home/u/open here/home file.qatxt'; chown -R u '/home/u/open here'`))
  await hostProject('open', 'open1'); await q.leaveSettings?.(); log('editors ' + JSON.stringify(await js(`await g().updateSettings({openInApplications:[{id:'qa-code',label:'QA code',command:A.t+'\\\\code.exe'},{id:'qa-other',label:'QA other',command:A.t+'\\\\notepad++.exe'},{id:'qa-args',label:'QA args',command:'"'+A.t+'\\\\code.exe" --reuse-window'}]});await zz(2000);return g().settings.openInApplications`, { t: TOOLS }))); log('watching ' + await watchMain())
  const c = '/mnt/c/qaopen/'
  for (const [n, p] of [['file', c + 'plain.qatxt'], ['name with space', c + 'with space.qatxt'], ['other letters', c + 'größe-名前.qatxt'], ['folder', c + 'sub folder'], ['Windows link', c + 'winlink.qatxt'], ['Linux link', c + 'wsllink.qatxt'], ['file in the Linux home', '/home/u/open here/home file.qatxt'], ['folder in the Linux home', '/home/u/open here']]) await acts('mounted', n, p, !/link/.test(n))
  log(await q.stopDistro('qarun')); if (up()) log('SETUP: the distro does not stay stopped, stopped case not run'); else { let on = null; const s = (async () => { for (const t = Date.now(); Date.now() - t < 45000; await sleep(300)) if (up()) on ??= Date.now() - t })(); await acts('stopped', 'file', c + 'plain.qatxt'); await s; log(`RESULT stopped: ${on === null ? 'the distro stayed stopped' : `the distro runs, first seen ${on} ms after the first act`}`) } q.hold('qarun')
  if (await again('\\n[automount]\\nenabled=true\\nroot=/\\n')) for (const [n, p] of [['file', '/c/qaopen/plain.qatxt'], ['folder', '/c/qaopen/sub folder']]) await acts('mount root /', n, p); else log('SETUP: host not ready with the changed mount root')
  if (await again('\\n[automount]\\nenabled=false\\n')) { log('real folder ' + root(`mountpoint /mnt/c; mkdir -p /mnt/c/qaopen; echo 'LINUX file, mounting is off' > /mnt/c/qaopen/plain.qatxt; chown -R u /mnt/c/qaopen; cat /mnt/c/qaopen/plain.qatxt`)); await acts('mounting off', 'same name as on C:', c + 'plain.qatxt') } else log('SETUP: host not ready with mounting off')
  await q.killApp().catch(() => ''); process.exit(0)
}

/** #83670: the menus a user clicks for a workspace of the WSL host; code.exe is a stand-in, Explorer is the real one */
export async function runMenus() {
  app(); try {
    q.hold('qarun'); const ed = join(TOOLS, 'editor.exe'); mkdirSync(TOOLS, { recursive: true }); log('build ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', join(import.meta.dirname, 'stand-in-editor.cjs'), '--outfile', ed], 240000).slice(-150)); copyFileSync(ed, join(TOOLS, 'code.exe')); process.env.PATH = `${TOOLS};${process.env.PATH}`
    const made = await hostProject('menus', 'menus1'); await q.leaveSettings?.(); log('editors ' + JSON.stringify(await js(`await g().updateSettings({openInApplications:[{id:'vscode',label:'VS Code',command:A.t+'\\\\code.exe'}]});g().setRightSidebarOpen(true);g().setRightSidebarTab('explorer');await zz(4000);return g().settings.openInApplications`, { t: TOOLS }))); log('watching ' + await watchMain())
    const items = () => js(`return [...document.querySelectorAll('[role=menuitem]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().replace(/\\n+/g,' | ')+(e.getAttribute('aria-disabled')||e.dataset.disabled!==undefined?' (off)':''))`)
    const right = async (find) => { const at = await js(q.rect(find)); if (!Array.isArray(at)) return 'NOT FOUND'; const W = await q.win(); for (const type of ['mousePressed', 'mouseReleased']) await W.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'right', clickCount: 1 }); W.close(); await sleep(1500); return at }
    const pick = (re) => q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.getClientRects().length&&${re}.test(e.innerText.trim()))`))
    const ROW = `[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.getClientRects().length&&decodeURIComponent(e.dataset.worktreeId).includes('/menus1/cw'))`, FILE = `[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length&&!e.closest('[data-tab-id]')&&e.innerText?.trim()==='a.txt').pop()`
    for (const [name, find, sub, re] of [['workspace row, File Explorer', ROW, true, '/^File Explorer/'], ['workspace row, VS Code', ROW, true, '/^VS Code/'], ['a.txt in the file list, Reveal', FILE, false, '/^Reveal in (File )?Explorer/'], ['a.txt in the file list, VS Code', FILE, true, '/^VS Code/']]) {
      await q.esc(); const n = calls().length; await asked(); const at = await right(find), first = await items(); let opened = null; if (sub) { opened = await pick('/^Open in(?! New)/'); await sleep(1200) } const list = await items(); await q.shot('menu-' + name.replace(/\W+/g, '-')); const c = await pick(re); await sleep(6000); const toasts = await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=dialog]')].map(e=>e.innerText.slice(0,200))`)
      log(`${name}: menu at ${JSON.stringify(at)} ${JSON.stringify(first)}; submenu ${opened} ${JSON.stringify(list)}`); log(`RESULT ${name}: ${c}; Orca asked for ${JSON.stringify(await asked())}; Explorer shows ${explorer() || 'nothing'}; stand-in ${calls().slice(n).join(' ') || 'NOT STARTED'}; messages ${JSON.stringify(toasts)}`)
    }
    log('workspace ' + JSON.stringify(made))
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { await q.killApp().catch(() => ''); process.exit(0) }
}
