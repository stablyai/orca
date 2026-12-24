// a profile damaged by v1.4.322 (state under C:\ and C:/), then the build under test, back, and forward again
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { key, keys, rows, select, show, stop } from './spellings.mjs'
const { step, log, js, guest } = q, NEW = q.root, OLD = 'D:\\a\\v322', C = 'C:\\trees8'
const use = (r) => { q.setRoot(r); log(`== build ${r === OLD ? 'v1.4.322' : 'under test'} ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])}`) }
const file = (id, f) => js(`await g().openFile({filePath:A.f,relativePath:A.f.split('\\\\').pop(),worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return g().openFiles.length`, { id, f })
const bash = async (n, cmdline) => { const id = await step(`${n}: new WSL shell tab`, () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.endsWith('\\\\'+A.n)||w.path.endsWith('/'+A.n));const t=g().createTab(w.id,undefined,'wsl.exe');g().setActiveTab?.(t.id);await zz(9000);return t.id`, { n })); if (cmdline) { await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`); await q.type(cmdline); await key('Enter', 13); await q.sleep(1500) } return id }
const hist = (tag) => 'HISTORY FILES ' + (q.stateFiles(tag).filter((f) => /history/i.test(f) && !/linux-x64|\.js$/.test(f) && !/\.(sqlite|db|json)$|-wal$/.test(f)).map((f) => `${f.split(/[\\/]/).slice(-3).join('/')}: ${q.ps(`(Get-Content '${f}') -join ' ; '`).slice(0, 200)}`).join('\n  ') || 'none')
const start = async (t, tag) => { await step(t, () => q.startApp(tag)); await q.sleep(12000); await show(t + ' STATE'); await q.shot(t.replace(/\W+/g, '-')) }
const end = async (tag) => { await stop(); log('ROWS\n' + rows(tag)); log('KEYS\n' + keys(tag)); log(hist(tag)) }
const upArrow = async (n) => { await step('open ' + n, () => select(`${C}\\${n}`)); await bash(n); await step(`${n}: up arrow`, () => key('ArrowUp', 38)); await q.shot(`up-${n}-${Date.now() % 1e5}`) }
export async function run({ tag = 'dm', move = false, w = 'w15', n1 = 'wa', n2 = 'wb' } = {}) {
  const N = [n1, n2]
  app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'trees8', N.join(' '), '')); log(q.ps(`foreach($n in '${n1}','${n2}'){ Set-Content ${C}\\$n\\b.txt 'second file' }`))
  use(OLD); await step('1 v1.4.322 first start', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await zz(500);await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` }))
  for (const n of N) { const id = await step('open ' + n, () => select(`${C}\\${n}`)); await bash(n, `echo first-${n}`); await step('a.txt', () => file(id, `${C}\\${n}\\a.txt`)); if (n === n1) { log(await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await q.type('DRAFT-8 ') } }
  await show('BEFORE'); await end(tag)
  await start('2 v1.4.322 second start', tag); log('KEYS\n' + keys(tag))
  for (const n of [n1]) { const id = await step('open ' + n, () => select(`${C}\\${n}`)); await bash(n, `echo second-${n}`); await step('b.txt', () => file(id, `${C}\\${n}\\b.txt`)) }
  await show('WITH NEW TABS'); await end(tag)
  use(NEW); await start('3 build under test', tag); log('KEYS\n' + keys(tag)); log(hist(tag))
  if (!move) {
    for (const n of N) await upArrow(n); await show('AFTER OPENING'); await end(tag)
    use(OLD); await start('4 back to v1.4.322', tag); await end(tag)
    use(NEW); await start('5 forward again', tag); await end(tag)
  } else {
    await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); await show('AFTER MOVE'); for (const n of N) { await step('open /mnt/c/trees8/' + n, () => select(`/mnt/c/trees8/${n}`)); await q.shot('moved-' + n) } await show('AFTER OPENING'); await end(tag)
  }
  log(guest('qarun', 'guest-hist.sh')); process.exit(0)
}
