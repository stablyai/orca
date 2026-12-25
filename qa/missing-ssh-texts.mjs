// #82839 on an SSH host: unsaved text of a worktree on a drive that goes away. The SSH host is an sshd in the test distro, a stand-in for another computer. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { short, listed, root, mount, text, look, away, back } from './missing-workspace-texts.mjs'
import { connect, sshd, sessionRows } from './ssh-old-move.mjs'
const { step, log, js, guest, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }
export async function run(...names) {
  app(); let i = 0
  for (const how of names) { // plain: away and back; quit: Orca also starts while the drive is away
    const w = `h${++i}${Date.now().toString(36).slice(-4)}`, tag = 'mh' + w, P = `/mnt/qav/${w}/wt`, word = 'TEXT' + w; log(`##### ssh ${how}`)
    const say = async (t) => { const s = await look(t, tag, word); sessionRows(tag, t, w); return s }
    const restart = async (t) => { await sleep(6000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(2000); await step(`start, ${t}`, () => q.startApp(tag, OFF)); if ((await connect())?.status !== 'connected') throw new Error('SETUP: the host does not connect after the start'); await sleep(20000); log('listed ' + short(await listed(w))) }
    try {
      q.hold('qarun'); log('fresh box ' + root(`pkill -u u -f 'orca|sshd: u@'; sleep 2; pkill -9 -u u -f orca; find /home/u -mindepth 1 -maxdepth 1 ! -name .ssh -exec rm -rf {} +; cp -rT /etc/skel /home/u; chown -R u:u /home/u; ls -A /home/u`)); log('drive ' + mount()); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', ''))
      log(root(`su - u -c 'mkdir -p /mnt/qav/${w}; cd ~/${w}/cw && echo base b > b.txt; git add b.txt; git -c user.name=qa -c user.email=qa@example.invalid commit -qm b; git worktree add -q -b wt ${P}; git worktree list'`)); const key = sshd(tag)
      await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
      const id = await js(`const r=await window.api.ssh.addTarget({target:{label:'box',host:'127.0.0.1',port:2222,username:'u',identityFile:A.key}}).catch(e=>'ERROR '+e.message);return r?.id||r?.target?.id||JSON.stringify(r)`, { key }); log('host added ' + short(id)); if ((await connect())?.status !== 'connected') throw new Error('SETUP: the host does not connect')
      log('project ' + short(await js(`const id=(await window.api.ssh.listTargets())[0].id,e=(await window.api.ssh.getState({targetId:id}))?.managedServer?.environmentId;if(!e)return 'NO SERVER';const r=await g().addRepoPath(A.p,'git',{runtimeEnvironmentId:e});await zz(3000);for(const x of g().repos)if(x.path===A.p){await g().updateRepo(x.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(x.id)}await zz(3000);return r?[r.path,r.executionHostId]:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText)`, { p: `/home/u/${w}/cw` }))); await q.leaveSettings().catch(String); const l = await listed(w); log('listed ' + short(l)); if (!l.includes(P)) throw new Error('SETUP: the worktree is not listed')
      if (!await text(tag, P, word)) throw new Error('SETUP: the worktree does not open'); const t0 = await say('typed'); if (!t0.drafts?.length) throw new Error('SETUP: the text is not there')
      if (!await away(w, P, true)) throw new Error('SETUP: the workspace never left the sidebar'); await sleep(5000); await say('drive away')
      if (how === 'quit') { await restart('drive still away'); await say('started, drive away') }
      if (!await back(w, P, true)) throw new Error('SETUP: the workspace did not come back'); await say('drive back'); await openIt(P); await sleep(5000); await say('drive back, workspace opened'); log('file on disk ' + root(`cat ${P}/a.txt`)); await restart('at the end'); await openIt(P); await sleep(6000); await say('after a restart')
    } catch (e) { log(/SETUP/.test(e.message) ? `${e.message}, case not run` : `CASE THREW ${e.stack}`); await q.shot('threw-' + w).catch(() => '') } finally { try { await q.killApp() } catch {} log('drive ' + mount()) }
  }
  process.exit(0)
}
