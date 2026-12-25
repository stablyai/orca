// #82912: workspaces of two projects on a WSL host leave the list and come back together, four times, with no layout change in between. Drive = a small virtual disk mounted in the distro; Git's records are moved aside and back by hand. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { short, listed, root, mount, edit } from './missing-workspace-texts.mjs'
const { step, log, js, guest, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }
export async function run() {
  app(); const w = 'r' + Date.now().toString(36).slice(-5), tag = 'rl' + w, U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}`, D = `/mnt/qav/${w}`, WT = ['cw-one', 'cw-two', 'ok-one', 'ok-two'].map((n) => `${D}/${n}`)
  const record = (on) => root(`cd /home/u/${w}; for p in cw ok; do ${on ? `mkdir -p $p/.git/worktrees; mv $p-records/* $p/.git/worktrees/` : `mkdir -p $p-records; mv $p/.git/worktrees/${'*'} $p-records/`}; done; chown -R u:u /home/u/${w}; su u -c 'git -C /home/u/${w}/cw worktree list; git -C /home/u/${w}/ok worktree list'`)
  const refetch = () => js(`for(const r of g().repos)if(r.path.includes(A.w))await g().fetchWorktrees(r.id);return 1`, { w }).catch(String)
  const until = async (n) => { const t = Date.now(); while (Date.now() - t < 90000) { const l = (await listed(w)).filter((p) => p.startsWith(D)); if (l.length === n) return `${Date.now() - t} ms`; await refetch(); await sleep(1000) } return null }
  const tabs = () => js(`return A.WT.map(p=>{const id=Object.values(g().worktreesByRepo).flat().find(x=>x.path===p)?.id;return [p.split('/').pop(),(g().unifiedTabsByWorktree[id]||[]).map(t=>t.contentType+':'+t.label),!!(g().groupsByWorktree||{})[id]]})`, { WT })
  const texts = () => js(`return Object.values(g().editorDrafts||{}).filter(v=>v.includes(A.w)).length`, { w }), said = () => js(`const r=window.__qa;window.__qa=[];return r`)
  const sound = (n) => tabs().then((l) => l.filter((t) => t[1].length === n[t[0]]).length)
  try {
    q.hold('qarun'); log('drive ' + mount()); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log(root(`su - u -c 'mkdir -p ${D}; for p in cw ok; do cd ~/${w}/$p; echo base b > b.txt; git add b.txt; git -c user.name=qa -c user.email=qa@example.invalid commit -qm b; for n in one two; do git worktree add -q -b $n ${D}/$p-$n; done; git worktree list; done'`.replaceAll('$p', '\$p')))
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
    for (const p of ['cw', 'ok']) await step('project ' + p, () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: `${U}\\${p}` }))
    await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 900); await q.leaveSettings(); await sleep(8000); const l = (await listed(w)).filter((p) => p.startsWith(D)); log('listed on the host ' + short(l)); if (l.length !== 4) throw new Error('SETUP: not four workspaces on the host')
    for (const P of WT) { const o = await step('open ' + P, () => openIt(P)); await js(`await g().openFile({filePath:A.p+'/b.txt',relativePath:'b.txt',worktreeId:A.id,language:'plaintext',mode:'edit'},{preview:false});await zz(3000);return 1`, { p: P, id: o.id }); if (P.endsWith('one')) await step('unsaved text', () => edit(`${P}/a.txt`, o.id, 'a.txt', 'TEXT' + w)) }
    await openIt(`/home/u/${w}/cw`); await sleep(25000); const first = await tabs(), n = Object.fromEntries(first.map((t) => [t[0], t[1].length])); log(`RESULT start: tabs ${short(first)}, unsaved texts ${await texts()}`); if (first.some((t) => !t[1].length)) throw new Error('SETUP: a workspace without tabs')
    log('watch ' + await js(`window.__qa=[];const t0=Date.now(),note=m=>window.__qa.push((new Date).toISOString().slice(11,23)+' '+m);for(const k of ['warn','error']){const f=console[k];console[k]=(...a)=>{const s=a.map(x=>x?.message||String(x)).join(' ');if(/layout|stream|connect|subscri/i.test(s))note(k+' '+s.slice(0,300));f(...a)}}let last='';setInterval(async()=>{const s=JSON.stringify((await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state]));if(s!==last){last=s;note('host '+s)}},250);return 'on'`))
    for (let i = 1; i <= 4; i++) {
      log(`-- round ${i}; away ${root('umount -l /mnt/qav')} ${record(false).replace(/\n/g, ' ; ')}`); const gone = await until(0); await sleep(3000); if (gone === null) throw new Error(`SETUP: round ${i}, the workspaces did not leave the list`)
      log(`left the list after ${gone}, tabs ${short(await tabs())}`); mount(); record(true); const t0 = Date.now(), here = await until(4); if (here === null) throw new Error(`SETUP: round ${i}, not all four came back`)
      let full = null; while (Date.now() - t0 < 45000) { if (await sound(n) === 4) { full = Date.now() - t0; break } await sleep(150) } await sleep(6000); const s = await said(); log(`RESULT round ${i}: listed again after ${here}, all tabs there ${full === null ? 'NOT within 45 s' : `after ${full} ms`}; tabs ${short(await tabs())}, unsaved texts ${await texts()}; layout stream resubscribed ${s.filter((x) => /resubscribes/.test(x)).length}, lost ${s.filter((x) => /stream lost/.test(x)).length}; host states ${short(s.filter((x) => / host /.test(x)))}; said ${short(s, 2500)}`); await q.shot(`${tag}-round-${i}`)
    }
    await openIt(WT[0]); await sleep(5000); log('RESULT at the end, first workspace opened: ' + short(await js(`return [(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>t.label),[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim())]`)) + ' ' + short(await said()))
  } catch (e) { log(/SETUP/.test(e.message) ? `${e.message}, case not run` : `CASE THREW ${e.stack}`); await q.shot('threw-' + w).catch(() => '') } finally { try { await q.killApp() } catch {} log('drive ' + mount()) }
  process.exit(0)
}
