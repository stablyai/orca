// published v1.4.326 on a PC where the Store alias of wsl.exe exists, started as a user starts it: own home, saved search path, nothing forced. Which wsl.exe does a new terminal run?
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { presence } from './released.mjs'
import { cases, verdict } from './mv.mjs'
import { latest, watch } from './pane-watch.mjs'
import { oldKit as K } from './off50.mjs'
const { step, log, js, sleep } = q, D = 'qarun', J = (x, n = 1800) => String(JSON.stringify(x)).slice(0, n)
const guest = (s) => q.wsl('-d', D, '-u', 'u', '-e', 'bash', '-c', `echo ${Buffer.from(s).toString('base64')}|base64 -d|bash`)
/** the places of the two folders among the Windows folders in the PATH of the shell with this pane key; no other variable or folder is printed */
const places = (tab) => guest(`for d in /proc/[0-9]*; do k=$(tr '\\0' '\\n' < $d/environ 2>/dev/null | sed -n 's/^ORCA_PANE_KEY=//p' | head -n 1); case "$k" in "${tab}:"*) l=$(tr '\\0' '\\n' < $d/environ | sed -n 's/^PATH=//p' | tr ':' '\\n' | grep '^/mnt/' | grep -niE '/(system32|windowsapps)/?$' | sed -E 's#^([0-9]+):.*/([^/]+)/?$#\\#\\1 \\2#' | tr '\\n' ' '); echo "\${l:-neither} of $(tr '\\0' '\\n' < $d/environ | sed -n 's/^PATH=//p' | tr ':' '\\n' | grep -c '^/mnt/')"; break;; esac; done 2>/dev/null; true`).trim()
/** the terminals' own wsl.exe processes with the members of their Windows job, from the newest record */
const panes = () => { const l = latest(), P = Object.fromEntries([...l.matchAll(/^\s*(\d+) parent (\d+) (\S+) (\S+) ?(.*)$/gm)].map((m) => [m[1], { parent: m[2], at: m[3], name: m[4], cmd: m[5] }])), out = {}; for (const m of l.matchAll(/^job held by (\d+): (.*)$/gm)) { const ids = m[2].trim().split(' '); if (ids.includes(m[1])) continue; const top = ids.find((x) => P[x]?.name === 'wsl.exe' && P[x].parent === m[1] && / sh -c "cd /.test(P[x].cmd)); if (top) out[`${top}@${P[top].at}`] = { exe: P[top].cmd.split(' --exec')[0].replace(/ -d .*/, ''), members: ids.length, names: ids.map((x) => P[x]?.name ?? x) } } return out }
export async function run() {
  app(); try { K.setup() } catch (e) { log('SETUP THREW ' + e.stack); process.exit(0) }
  const w = 'rh' + Date.now().toString(36).slice(-5), tag = w, U = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw`, seen = new Set(); let wt = null, t0 = 0
  // what Explorer would give the app: the saved path of the machine, then of the user; the account's own folders
  const saved = q.ps(`[Environment]::GetEnvironmentVariable('Path','Machine').TrimEnd(';')+';'+[Environment]::GetEnvironmentVariable('Path','User')`).trim(), where = saved.split(';').filter(Boolean).flatMap((x, i) => /\\(system32|windowsapps)\\?$/i.test(x) ? [`#${i + 1} ${x.replace(/\\$/, '').split('\\').pop()}`] : []); log(`the path Orca is started with: ${where.join(', ')} of ${saved.split(';').filter(Boolean).length}`)
  const before = globalThis.START_HOOK; globalThis.START_HOOK = (x) => { t0 = Date.now(); return { ...(before?.(x) ?? x), PATH: saved, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, HOME: undefined, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined } }
  const one = async (name) => {
    const at = Math.round((Date.now() - t0) / 1000), old = await js(`return (g().tabsByWorktree[A.id]||[]).map(t=>t.id)`, { id: wt }), tab = await js(`const t=g().createTab(A.id);const id=t?.id??t;g().setActiveView?.('terminal');g().setActiveTab?.(id);await zz(9000);return id`, { id: wt }); watch(D); let mine = [], p = ''
    for (let i = 0; i < 20 && !(mine.length && p); i++) { await sleep(3000); mine = Object.entries(panes()).filter(([k]) => !seen.has(k)); p = places(tab) } await sleep(6000); const all = panes(); mine = Object.entries(all).filter(([k]) => !seen.has(k)); for (const k of Object.keys(all)) seen.add(k)
    await q.shot('real-' + name.replace(/\W+/g, '-')); log(`RESULT ${name}, asked ${at} s after the start of the app (${old.length} terminals before): new ${J(mine)} | pane PATH, Windows folders only: ${p || 'not found'}`); log(latest()); verdict(`${name}: recorded`, mine.length && p ? true : null, { new: mine.length, path: p })
  }
  await cases(['which wsl.exe', async () => {
    log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '').slice(0, 160)); globalThis.PAGE_UP = async () => log('the user is there ' + J(await presence(true)))
    await step('first start', () => q.startApp(tag, {})); await K.consent('v1.4.326'); log('its home is the account\'s own: ' + await q.mainJs(`return [process.env.USERPROFILE===A.u,process.env.LOCALAPPDATA===A.l,require('os').homedir()===A.u]`.replaceAll('A.u', JSON.stringify(process.env.USERPROFILE)).replaceAll('A.l', JSON.stringify(process.env.LOCALAPPDATA))).then(J, String)); await step('settings', q.basics); await globalThis.PK?.welcome(); const r = await step('project', () => q.addProject(U, 'git')); if (!r?.id || r.host !== 'local') throw new Error('SETUP: not added on this computer ' + J(r)); const o = await openIt(U); wt = o?.id; if (!wt) throw new Error('SETUP: not open ' + J(o)); log('WSL hosts ' + await q.setBridge(true).catch(String))
    await one('1 first start, as early as the project allows'); await sleep(120000); await one('2 first start, 2 min later'); log('quit ' + await q.quitApp()); await sleep(5000)
    globalThis.PAGE_UP = async () => { for (let i = 0; i < 60; i++) { if (await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.id===A.id)`, { id: wt }).catch(() => false)) break; await sleep(500) } await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);return 1`, { id: wt }); await one('3 after a restart, at once') }
    await step('second start', () => q.startApp(tag, {})); await sleep(120000); await one('4 after a restart, 2 min later'); log('quit ' + await q.quitApp().catch(String))
  }]); await q.killApp().catch(() => ''); process.exit(0)
}
