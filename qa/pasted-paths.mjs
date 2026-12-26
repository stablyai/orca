// Windows spellings pasted into the path fields of a WSL host: Add Project > Host path (#84102), Create project > Location (#84133), Settings > Worktree location and Workspace directory (#84180). No agent
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject } from './bridge-drop.mjs'
const { log, js, sleep } = q, HOST = 'runtime:wsl%3Aqarun', J = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const verdicts = [], verdict = (t, ok, x) => { const v = `VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${t} | ${J(x)}`; verdicts.push(v); log(v) }
const user = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-lc', c + '; true').trim()
const share = (p, d = 'qarun') => `\\\\wsl.localhost\\${d}${p.replaceAll('/', '\\')}`
const DLG = `[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length)`
const key = async (k, code, vk) => { const W = await q.win(); for (const type of ['rawKeyDown', 'keyUp']) await W.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk }); W.close(); await sleep(400) }
/** a click into the field, everything selected, then the text arrives in one piece like a paste */
async function paste(find, text) {
  const c = await q.click(q.rect(find)); await sleep(400); await js(`const e=${find};e?.focus();e?.select?.();return 1`); const W = await q.win(); await W.send('Input.insertText', { text }); W.close(); await sleep(700)
  const now = await js(`return (${find})?.value??null`); log(`pasted ${J(text)} ${c}, field ${J(now)}`); return now === text
}
const said = () => js(`const d=${DLG};return {dialog:d?.innerText.replace(/\\n+/g,' | ').slice(0,900)??'closed',alerts:[...document.querySelectorAll('[role=alert],[data-field-error]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,500)),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))}`)
const listed = () => js(`await g().fetchReposForAllHosts?.();return g().repos.map(r=>[r.path,r.executionHostId||'local'])`)
const button = (re) => q.click(q.rect(`[...(${DLG})?.querySelectorAll('button')||[]].find(b=>b.getClientRects().length&&!b.disabled&&new RegExp(${JSON.stringify(re)}).test(b.innerText.trim()))`))
const close = () => js(`g().closeModal();await zz(1500);return 1`)
const open = (kind, host = HOST) => js(`g().closeModal();await zz(800);g().openModal('add-repo',{entryRequest:{id:Date.now(),kind:A.kind,hostId:A.host}});await zz(3500);return ${DLG}?.innerText.replace(/\\n+/g,' | ').slice(0,500)??'NO DIALOG'`, { kind, host })
const gone = async (ms = 25000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(700)) { const s = await said(); if (s.alerts.length || s.toasts.length || s.dialog === 'closed') return s } return said() }

async function addField(w, H) {
  user(`for p in p1 p2 p3; do cp -r ${H}/cw ${H}/$p; done; ls ${H}`); const F = `document.getElementById('server-project-path')`
  for (const [t, text, want, kind] of [
    ['own distro, \\\\wsl.localhost', share(`${H}/p1`), `${H}/p1`, 'works'], ['own distro, \\\\wsl$', share(`${H}/p2`).replace('wsl.localhost', 'wsl$'), `${H}/p2`, 'works'],
    ['a C: folder', 'C:\\Users\\Public', null, 'drive'], ['quoted, as Copy as path gives it', `"${share(`${H}/p3`)}"`, `${H}/p3`, globalThis.QUOTED ? 'works' : 'note'], ...(globalThis.QUOTED ? [['quoted C: folder', '"C:\\Users\\Public"', null, 'drive']] : [])
  ]) {
    log(`\n##### Host path, ${t}`); log('dialog ' + await open('browse-runtime')); if (!await js(`return !!${F}`)) log('leave the folder list ' + await button('^Cancel$')); await sleep(800); if (!await js(`return !!${F}`)) log('open the field ' + await button('Enter host path')); await sleep(800)
    if (!await paste(F, text)) { await q.shot(`add-${kind}-not-pasted`); verdict(`Host path, ${t}`, null, 'the field did not take the text'); continue }
    const before = await listed(); log('Add ' + await button('^Add Git Project')); const s = await gone(); await sleep(2500); const now = await listed(), end = await said(); await q.shot(`add-${t}`.replace(/\W+/g, '-')); const fresh = now.filter(([p]) => !before.some(([b]) => b === p))
    if (kind === 'works') verdict(`Host path, ${t}: added as its Linux path on the host`, fresh.length === 1 && fresh[0][0] === want && fresh[0][1] === HOST, [fresh, s])
    else if (kind === 'drive') verdict(`Host path, ${t}: drive notice, nothing added`, !fresh.length && /drive|Windows/i.test(J(s.alerts)), [fresh, s])
    else log(`RESULT Host path, ${t}: ${J([fresh, s, end], 2500)}`)
    await close()
  }
}
async function createField(w, H) {
  user(`mkdir -p ${H}/loc`); const F = `[...(${DLG})?.querySelectorAll('input')||[]].find(e=>e.getClientRects().length&&e.getAttribute('aria-labelledby')&&(document.getElementById(e.getAttribute('aria-labelledby'))?.innerText||'').trim()==='Location')`
  let i = 0; for (const [t, text, kind] of [['own distro, \\\\wsl.localhost', share(`${H}/loc`), 'works'], ['own distro, \\\\wsl$', share(`${H}/loc`).replace('wsl.localhost', 'wsl$'), 'works'], ['a C: folder', 'C:\\Users\\Public', 'drive'], ['quoted, as Copy as path gives it', `"${share(`${H}/loc`)}"`, globalThis.QUOTED ? 'works' : 'note'], ...(globalThis.QUOTED ? [['quoted C: folder', '"C:\\Users\\Public"', 'drive']] : [])]) {
    const name = `made${++i}`; log(`\n##### Location, ${t}`); log('dialog ' + await open('create'))
    if (!await js(`return !!(${F})`)) { log('open the location ' + await q.click(q.rect(`[...(${DLG})?.querySelectorAll('button[aria-expanded=false]')||[]].find(b=>b.getClientRects().length&&!/Host/.test(b.getAttribute('aria-label')||''))`))); await sleep(1200) }
    await paste(`document.getElementById('create-project-name')`, name)
    if (!await paste(F, text)) { await q.shot(`create-${kind}-not-pasted`); verdict(`Location, ${t}`, null, ['the field did not take the text', await said()]); await close(); continue }
    const before = await listed(); log('Create ' + await button('^Create project')); const s = await gone(); await sleep(3000); const now = await listed(), end = await said(), disk = user(`ls -d ${H}/loc/${name}/.git; ls -A ${H} | tr '\\n' ' '`); await q.shot(`create-${t}`.replace(/\W+/g, '-')); const fresh = now.filter(([p]) => !before.some(([b]) => b === p))
    if (kind === 'works') verdict(`Location, ${t}: created in that Linux folder`, fresh.length === 1 && fresh[0][0] === `${H}/loc/${name}` && fresh[0][1] === HOST && disk.startsWith(`${H}/loc/${name}/.git`), [fresh, disk, s])
    else if (kind === 'drive') verdict(`Location, ${t}: drive notice, nothing created`, !fresh.length && /drive|Windows/i.test(J(s.alerts)), [fresh, s])
    else log(`RESULT Location, ${t}: ${J([fresh, disk, s, end], 2500)}`)
    await close()
  }
}
/** the same fields with this computer as the host */
async function localFields(w, H) {
  const D = 'C:\\qa paste', F = `[...(${DLG})?.querySelectorAll('input')||[]].find(e=>e.getClientRects().length&&e.getAttribute('aria-labelledby')&&(document.getElementById(e.getAttribute('aria-labelledby'))?.innerText||'').trim()==='Location')`; q.ps(`New-Item -ItemType Directory -Force '${D}\\loc' | Out-Null`); user(`mkdir -p ${H}/locwin`); let i = 0
  for (const [t, text, want] of [['C: without quotes', `${D}\\loc`, D + '\\loc'], ['quoted C:', `"${D}\\loc"`, D + '\\loc'], ['quoted \\\\wsl.localhost', `"${share(`${H}/locwin`)}"`, null]]) {
    const name = `here${++i}`; log(`\n##### Location on this computer, ${t}`); log('dialog ' + await open('create', 'local')); if (!await js(`return !!(${F})`)) { log('open the location ' + await q.click(q.rect(`[...(${DLG})?.querySelectorAll('button[aria-expanded=false]')||[]].find(b=>b.getClientRects().length&&!/Host/.test(b.getAttribute('aria-label')||''))`))); await sleep(1200) }
    await paste(`document.getElementById('create-project-name')`, name); if (!await paste(F, text)) { await q.shot(`local-${i}-not-pasted`); verdict(`this computer, Location, ${t}`, null, ['the field did not take the text', await said()]); await close(); continue }
    const before = await listed(); log('Create ' + await button('^Create project')); const s = await gone(); await sleep(3000); const now = await listed(), fresh = now.filter(([p]) => !before.some(([b]) => b === p)), end = await said(); await q.shot(`local-create-${i}`)
    const disk = want ? q.ps(`Test-Path '${want}\\${name}\\.git'`).trim() : user(`ls -d ${H}/locwin/${name}/.git`); if (want) verdict(`this computer, Location, ${t}: created in that folder`, fresh.length === 1 && fresh[0][0].replaceAll('/', '\\').toLowerCase() === `${want}\\${name}`.toLowerCase() && /True/.test(disk), [fresh, disk, s]); else log(`RESULT this computer, Location, ${t}: ${J([fresh, disk, s, end], 2500)}`); await close()
  }
  log('\n##### Host path with this computer chosen'); log('dialog ' + await open('browse-runtime', 'local')); log(`RESULT is there a Host path field for this computer: ${await js(`return !!document.getElementById('server-project-path')`)}; ${J(await said())}`); await q.shot('local-host-path'); await close()
}
async function settingsFields(w, H, made) {
  const repo = made.id.split('::')[0], ls = () => user(`ls -A ${H}/cw | tr '\\n' ' '`), own = ls()
  // the place of a field is found by its visible name
  const place = (name) => `(()=>{const l=[...document.querySelectorAll('label')].find(e=>e.getClientRects().length&&e.innerText.trim()===${JSON.stringify(name)});let p=l;for(let i=0;i<4&&p;i++){p=p.parentElement;const x=p?.querySelector('input');if(x)return x}})()`
  const WT = place('Worktree location'), WD = place('Workspace directory')
  const show = async (which) => { await js(`g().closeSettingsPage?.();await zz(1500);return 1`); await js(which === 'repo' ? `g().openSettingsPage();g().openSettingsTarget({pane:'repo',repoId:A.repo});await zz(4000);return 1` : `g().openSettingsPage();g().openSettingsTarget({pane:'general',repoId:null,hostScope:{kind:'environment',environmentId:'wsl:qarun'}});await zz(4000);return 1`, { repo })
    if (!await js(`return !!(${which === 'repo' ? WT : WD})`)) { await q.click(q.rect(`(()=>{const t=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(which === 'repo' ? 'Worktrees & files' : 'Workspace folder')});t?.scrollIntoView({block:'center'});return t})()`)); await sleep(2500) } }
  const value = async (which) => { await show(which); return js(`return (${which === 'repo' ? WT : WD})?.value??'NO FIELD'`) }
  const saved = () => js(`return g().repos.find(r=>r.id===A.repo)?.worktreeBasePath??null`, { repo })
  const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))`)
  const clear = () => js(`for(const b of document.querySelectorAll('[data-sonner-toast] [data-close-button]'))b.click();await zz(800);return 1`)
  const leave = async () => { await key('Tab', 'Tab', 9); await sleep(3500) }
  const tree = async (name) => js(`const r=await window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:'worktree.create',params:{repo:'id:'+A.repo,name:A.name},wake:true,timeoutMs:120000});return r?.ok?(r.result?.worktree?.path??JSON.stringify(r.result).slice(0,500)):JSON.stringify(r?.error??r)`, { repo, name })
  const first = await value('repo'), firstHost = await value('general'); await q.shot('settings-general'); log(`fields before ${J([first, firstHost])}`); if (first === 'NO FIELD' || firstHost === 'NO FIELD') { await show('repo'); await q.shot('settings-repo'); throw new Error('SETUP: a field was not found') }

  log('\n##### 1 quoted path in Worktree location'); await show('repo'); await paste(WT, `"${share('/home/u/wt-a')}"`); await leave(); let v = await js(`return (${WT})?.value`), t = await toasts(); await q.shot('wt-quoted')
  verdict('1 Worktree location, quoted: the field shows the Linux path', v === '/home/u/wt-a' && await saved() === '/home/u/wt-a', { field: v, saved: await saved(), toasts: t }); let p = await tree('one'); await sleep(2000)
  verdict('1 a new worktree is under it, the project folder is unchanged', String(p).startsWith('/home/u/wt-a/') && user(`ls -d ${p}/.git`).includes('.git') && ls() === own, { path: p, project: [own, ls()] })
  await clear()
  log('\n##### 1b the same without quotes'); await show('repo'); await paste(WT, share('/home/u/wt-a2')); await leave(); v = await js(`return (${WT})?.value`); t = await toasts(); await q.shot('wt-plain'); p = await tree('oneb'); verdict('1b Worktree location, no quotes: a new worktree is under the Linux folder', v === '/home/u/wt-a2' && String(p).startsWith('/home/u/wt-a2/'), { field: v, saved: await saved(), toasts: t, path: p }); await clear()

  log('\n##### 2 Workspace directory of the host'); await show('repo'); log('Use global ' + await q.click(q.rect(`(()=>{let p=${WT};for(let i=0;i<4&&p;i++){p=p.parentElement;const b=[...p.querySelectorAll('button')].find(b=>b.innerText.trim()==='Use global');if(b)return b}})()`))); await sleep(2500); log('saved now ' + J(await saved()))
  await show('general'); await paste(WD, share('/home/u/wt-b')); await leave(); v = await js(`return (${WD})?.value`); t = await toasts(); await q.shot('wd-plain'); p = await tree('two')
  verdict('2 Workspace directory: Linux path shown, a new worktree lands under it', v === '/home/u/wt-b' && await value('general') === '/home/u/wt-b' && String(p).startsWith('/home/u/wt-b/'), { field: v, toasts: t, path: p, project: ls() === own }); await clear()
  await show('general'); await paste(WD, `"${share('/home/u/wt-b2')}"`); await leave(); verdict('2b Workspace directory, quoted: Linux path saved', await value('general') === '/home/u/wt-b2', { field: await value('general'), toasts: await toasts() }); await clear()

  await show('repo'); await paste(WT, '/home/u/wt-old'); await leave()
  for (const [which, F, name] of [['repo', WT, 'Worktree location'], ['general', WD, 'Workspace directory']]) for (const [text, want] of [['C:\\wt', /inside qarun/], [share('/home/x', 'Debian'), /Debian/]]) {
    log(`\n##### 3 ${name}, ${text}`); await clear(); const old = await value(which); await paste(F, text); await leave(); t = await toasts(); await q.shot(`3-${which}-${want.source}`.replace(/\W+/g, '-')); log('field after leaving ' + J(await js(`return (${F})?.value`)))
    await q.click(q.rect(F)); await leave(); const again = await toasts(), after = await value(which); verdict(`3 ${name}, ${text}: a message, not saved, also when left twice`, want.test(J(t)) && after === old, { toasts: t, second: again, old, after })
  }
  log('\n##### 4 /mnt/c'); await clear(); await show('repo'); await paste(WT, '/mnt/c/wt-c'); await leave(); t = await toasts(); await q.shot('mnt-c'); verdict('4 /mnt/c/wt-c is saved as typed, no message', await saved() === '/mnt/c/wt-c' && await value('repo') === '/mnt/c/wt-c' && !t.length, { saved: await saved(), toasts: t })
  await show('repo'); await paste(WT, first); await leave(); await show('general'); await paste(WD, firstHost); await leave(); log('restored ' + J([await value('repo'), await value('general')]))
}
export async function run(...names) {
  app(); const w = `pp${Date.now().toString(36).slice(-4)}`, H = `/home/u/${w}`
  try { const made = await hostProject('paths', w); user('git config --global user.name QA; git config --global user.email qa@example.invalid'); for (const n of names) try { log(`\n===== ${n}`); await { add: addField, create: createField, settings: settingsFields, local: localFields }[n](w, H, made) } catch (e) { log(`CASE ${n} THREW ${e.stack}`); await q.shot(`threw-${n}`).catch(() => '') } } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); try { await q.killApp() } catch {} process.exit(0)
}
