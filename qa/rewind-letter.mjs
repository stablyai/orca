// #79793: "Rewind chat & files" in a project on W: after W: leads to another folder that holds the same Git refs
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, cmd } = q, git = (d, ...a) => q.sh('git', ['-C', d, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', ...a])
const files = (d, p = '') => existsSync(d) ? readdirSync(d).filter((n) => n !== '.git').flatMap((n) => statSync(join(d, n)).isDirectory() ? files(join(d, n), p + n + '/') : [`${p + n}=${readFileSync(join(d, n), 'utf8').trim().replace(/\r?\n/g, ',')}`]).sort().join(' ; ') : '(no folder)'
const drop = () => log(`W: dropped ${q.dropLetter('W').replace(/\s+/g, ' ')}`)
const verdicts = []
// how: same = W: stays; copy = W: leads to a copy with .git; worktree = to another worktree of the repository; net = like copy, by a Windows share;
// back = away and back again; gone = no W: at all; disk = a project on the runner's own D:. restart = Orca is started again after W: changed
async function one(tag, id, how, restart, kind = 'git') {
  const root = how === 'disk' || how === 'dead' ? `D:\\rw${id}` : `C:\\rw${id}`, first = `${root}\\first\\app`, second = `${root}\\second\\app`, share = `\\\\localhost\\rw${id}`, net = how === 'net', local = how === 'disk' || how === 'dead', P = local ? first : 'W:\\app'
  const lead = (to) => { drop(); log(`W: -> ${to} ` + (net ? cmd(`net use W: ${share}\\${to} /persistent:no`) : cmd(`subst W: ${root}\\${to} && echo ok`)) + ' | ' + q.letter('W')) }
  log(`##### rewind, ${how}, added as ${kind}${restart ? ', Orca started again after the change' : ''}`); mkdirSync(first, { recursive: true }); mkdirSync(`${root}\\second`, { recursive: true }); writeFileSync(join(first, 'a.txt'), 'base\n'); git(first, 'init', '-q', '-b', 'main'); git(first, 'add', '-A'); log('first folder ' + git(first, 'commit', '-qm', 'base') + git(first, 'log', '--oneline'))
  if (net) log(cmd(`net share rw${id}=${root} /grant:everyone,full`)); if (!local) lead('first')
  // a network drive that Windows still lists but whose share is gone
  if (how === 'dead') { mkdirSync(`${root}\\share`, { recursive: true }); log(cmd(`net share dead${id}=${root}\\share /grant:everyone,full`) + ' ' + cmd(`net use X: \\\\localhost\\dead${id} /persistent:no`) + ' ' + cmd(`net share dead${id} /delete /y`) + ' | X: opens: ' + cmd('dir X:\\', 60000).replace(/\s+/g, ' ').slice(0, 200) + ' | ' + q.letter('X')) }
  await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); const made = await q.projects([['app', P, kind]]); if (!made.app) return verdicts.push(`${how}: NOT RUN, no project`); await step('say 3', () => q.say('turn-1 edit-3'), 400); await q.sleep(4000)
  const used = files(first); log('FIRST after three edits ' + used); if (!/new-3/.test(used)) return void (await q.killApp(), verdicts.push(`${how}: NOT RUN, the agent did not write three edits`)); log('checkpoint refs ' + git(first, 'for-each-ref', '--format=%(refname)').replace(/\n/g, ' ').slice(0, 700))
  if (how === 'worktree') log('worktree ' + git(first, 'worktree', 'add', '-q', '-b', 'other', second)); else if (!['same', 'disk', 'dead'].includes(how)) { cpSync(first, second, { recursive: true }); log('copy ' + files(second)) }; const other = existsSync(second); if (other) { writeFileSync(join(second, 'a.txt'), 'MY OWN TEXT\n'); writeFileSync(join(second, 'mine.txt'), 'MINE\n') }
  if (!other && !['same', 'disk', 'dead', 'gone'].includes(how)) { await q.killApp(); drop(); return void verdicts.push(`${how}: NOT RUN, no second folder`) } const before = [files(first), files(second)]; if (restart) await step('quit', () => q.quitApp())
  if (['copy', 'worktree', 'net', 'back'].includes(how)) lead('second'); if (how === 'back') { await q.sleep(3000); lead('first') } if (how === 'gone') drop()
  if (restart) { await step('start again', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await q.sleep(6000); log('the chat ' + JSON.stringify(await q.js(`const T=Object.values(g().unifiedTabsByWorktree).flat().find(t=>t.contentType==='agent-session');if(T)g().activateTab?.(T.id);await zz(5000);return [T?.label,document.querySelectorAll('button[aria-label*="ewind"]').length]`))) }
  const r = await step('rewind chat and files to before edit-2', () => q.rewind('edit-2'), 1600); await q.shot(tag + '-end'); await q.sleep(4000); const after = [files(first), files(second)]
  log(`FIRST before ${before[0]}\n      after  ${after[0]}\nSECOND before ${before[1]}\n       after  ${after[1]}`); const restored = !/new-2|new-3|edited 2/.test(after[0]) && /edited 1/.test(after[0]), ran = r && !/^(NOBUTTON|NODIALOG)/.test([r].flat()[0])
  const v = `RESULT ${how}${restart ? ' after a restart' : ''}: ${ran ? '' : 'NO REWIND DIALOG, no result; '}files box ${r?.files}${r?.dis ? ' (off)' : ''}; first folder ${restored ? 'restored' : after[0] === before[0] ? 'unchanged' : 'CHANGED'}; other folder ${!other ? 'none' : after[1] === before[1] ? 'unchanged' : 'OVERWRITTEN'}; says ${JSON.stringify([r?.dialog, r?.left]).slice(0, 1100)}`; log(v); verdicts.push(v)
  await step('kill', async () => (await q.killApp()).slice(0, 40)); if (!local) drop(); else if (how === 'dead') log('X: removed ' + q.dropLetter('X').replace(/\s+/g, ' ')); if (net) cmd(`net share rw${id} /delete /y`)
}
export async function run(...cases) { app(); log('stand-in agent ' + q.buildAgent()); log('git: ' + q.sh('git', ['config', '--global', '--add', 'safe.directory', '*'])); let i = 0; for (const c of cases) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; try { await one('rw' + id, id, ...c) } catch (e) { log(`CASE ${c} THREW ${e.stack}`); try { await q.killApp() } catch {} drop() } } log('\n' + verdicts.join('\n')); process.exit(0) }
