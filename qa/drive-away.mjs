// #82570: a workspace Orca created on a Windows drive stays there because the distro can't reach the drive during the move. Once the drive is back the host must list it; a worktree the user has hidden must stay hidden. The drive is a small virtual disk of its own
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const root = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const listed = (w) => js(`return Object.entries(g().worktreesByRepo).flatMap(([k,v])=>v.map(x=>[x.path,x.displayName,g().repos.find(r=>r.id===k)?.executionHostId||'local'])).filter(x=>x[0].includes(A.w))`, { w })
const back = () => root('mkdir -p /mnt/v; mountpoint -q /mnt/v || mount -t drvfs V: /mnt/v -o metadata,uid=1000,gid=1000; mountpoint /mnt/v; ls /mnt/v')
const away = () => root('umount /mnt/v || umount -l /mnt/v; mountpoint /mnt/v; ls -A /mnt/v | wc -l')
function disk() {
  if (existsSync('V:\\')) return 'V: is there'
  const f = join(q.tmp, 'disk.txt'); writeFileSync(f, `create vdisk file="${join(q.tmp, 'v.vhdx')}" maximum=200 type=expandable\r\nattach vdisk\r\ncreate partition primary\r\nformat fs=ntfs quick label=qa\r\nassign letter=V\r\n`)
  return q.sh('diskpart', ['/s', f], 90000).split(/\r?\n/).filter((l) => /success|error|fail/i.test(l)).join(' ; ') + ` | V: there ${existsSync('V:\\')}`
}
const database = (w) => q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `\`ls -d /home/u/.orca-remote/runtimes/*/bin/node | head -1\` ${q.wp(join(q.here, 'db-names.cjs'))} v/trees-${w} 2>&1 | tail -20`)
const line = () => js(`return [...document.querySelectorAll('section')].filter(e=>e.offsetParent&&/Hiding \\d+ discovered/.test(e.innerText)).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,200))`)
async function one(w, tag) {
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, T = `V:\\trees-${w}`
  q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log('drive: ' + disk()); log('mounted in the distro: ' + back())
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{worktreeBasePath:A.T});await zz(2000);const x=g().repos.find(x=>x.id===r.id);return [x.path,x.worktreeBasePath]`, { p: U, T }))
  const made = await step('Orca creates "mine" on V:', () => js(`const r=g().repos.find(r=>r.path===A.u);const x=await g().createWorktree({repoId:r.id,name:'mine'}).catch(e=>({error:String(e?.message||e)}));await zz(4000);return {path:x.worktree?.path,id:x.worktree?.id,error:x.error}`, { u: U })); if (!made?.path || !/^V:/i.test(made.path)) return log('SETUP: Orca made no workspace on V:, case not run')
  log('Git adds "theirs": ' + root(`su - u -c 'cd ~/${w}/cw && D=$(git worktree list | grep mine | cut -d" " -f1) && git worktree add -q -b theirs "$(dirname $D)/theirs"; git worktree list'`))
  const see = (v) => js(`const r=g().repos.find(r=>r.path===A.u);await g().updateRepo(r.id,{externalWorktreeVisibility:A.v});await zz(1000);await g().fetchWorktrees(r.id);await zz(3000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { u: U, v })
  await step('show external worktrees', () => see('show')); await step('open theirs once', () => openIt((made.path.replace(/mine$/, 'theirs')))); await q.sleep(3000)
  await step('close every tab of both', () => js(`for(const x of Object.values(g().worktreesByRepo).flat().filter(x=>/^V:/i.test(x.path)))for(const t of [...(g().tabsByWorktree[x.id]||[])])g().closeTab(t.id);await zz(3000);return Object.entries(g().unifiedTabsByWorktree).filter(([k])=>/V:/i.test(k))`)); await step('the user hides external worktrees again', () => see('hide'))
  await step('open main', () => openIt(U)); await step('add host', () => q.addHost('qarun'), 300); log('before the move ' + short(await listed(w))); await q.sleep(4000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); log('drive away from the distro: ' + away()); await step('start', () => q.startApp(tag, OFF)); await q.sleep(12000); log('listed with the drive away ' + short(await listed(w)))
  await step('move', () => q.moveAll('qarun'), 1200); await q.leaveSettings(); await q.sleep(6000); const now = await listed(w); log('after the move, drive away ' + short(now)); if (!now.some((x) => /^runtime:/.test(x[2]))) { log('SETUP: the move did not finish, case not run'); return }
  const host = () => js(`const r=await window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:'repo.list'}).catch(String);return (r?.result?.repos||[]).filter(x=>x.path.includes(A.w)).map(x=>({path:x.path,external:x.externalWorktreeVisibility,imported:x.importedExternalWorktreePaths,base:x.worktreeBasePath}))`, { w })
  log('HOST ' + short(await host())); log('host database, before it is listed\n' + database(w)); log('hidden line ' + short(await line()))
  log('drive back: ' + back()); await step('look again', () => js(`for(const r of g().repos)if(r.path.includes(A.w))await g().fetchWorktrees(r.id);await zz(5000);return 1`, { w })); log('drive back, nothing restarted ' + short(await listed(w)))
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await step('restart', () => q.startApp(tag, OFF)); await q.sleep(12000); const end = await listed(w); log('drive back, Orca restarted ' + short(end)); log('hidden line ' + short(await line()))
  const P = made.path.replace(/^V:/i, '/mnt/v').replaceAll('\\', '/'), o = await step('open mine', () => openIt(P)); await q.sleep(6000); const at = await js(`return [g().activeWorktreeId?.replace(/^.*?::/,''),(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>t.contentType+':'+t.label),[...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().slice(-80))]`); log('open mine ' + short([o, at])); await q.shot(tag + '-end'); log('host database, after it is listed\n' + database(w))
  log(`RESULT mine (made by Orca) listed ${end.some((x) => x[0].endsWith('/mine'))}, opens ${at?.[0] === P}; theirs (hidden by the user) listed ${end.some((x) => x[0].endsWith('/theirs'))} (must be false)`)
}
export async function run(times = 1) { app(); for (let i = 1; i <= times; i++) { const w = `v${i}${Date.now().toString(36).slice(-4)}`; log(`##### ${w}`); try { await one(w, 'da' + w) } catch (e) { log('CASE THREW ' + e.stack) } try { await q.killApp() } catch {} back() } process.exit(0) }
