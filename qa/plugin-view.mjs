// #91224: a trusted-worker plugin serves a page on 127.0.0.1 and opens it for a project, before and after its move to a WSL host
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
const { step, log, js, guest, sleep } = q, J = (x, n = 1500) => (JSON.stringify(x) ?? 'undefined').slice(0, n)
const DIR = join(q.here, 'plugin-view'), KEY = 'local.qa-view'
export async function run({ tag = 'pv', w = 'w91224' } = {}) {
  app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', ''))
  const P = globalThis.PACKED_EXE, dev = P ? null : ['node', join(q.root, 'out', 'cli', 'index.js')], cli = dev ?? [join(dirname(P), 'resources', 'bin', 'orca.exe')]
  if (!existsSync(cli.at(-1))) throw new Error('SETUP: no CLI at ' + cli.at(-1))
  const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|GITHUB_|ACTIONS_|RUNNER_|QA_|GH_|NODE_OPTIONS$)/i.test(k)) env[k] = v
  env.ORCA_USER_DATA_PATH = join(q.dataDir(tag), P ? 'orca' : 'orca-dev')
  const orca = (...a) => { const r = spawnSync(cli[0], [...cli.slice(1), ...a, '--json'], { encoding: 'utf8', timeout: 90000, windowsHide: true, env, cwd: q.tmp }); let j = null; try { j = JSON.parse(r.stdout) } catch {} return { code: r.status, j, text: `${r.stdout}${r.stderr}`.replace(/\s+/g, ' ').trim() } }
  const ask = (name, data) => { const r = orca('plugin', 'dev', 'request', KEY, name, '--timeout-ms', '80000', ...(data ? ['--data', JSON.stringify(data)] : [])); const v = r.j?.result?.result; if (!v) log(`ASK ${name} FAILED ${r.text.slice(0, 900)}`); return v }
  const curl = (port) => q.sh('curl.exe', ['--noproxy', '*', '-m', '5', '-sS', '-o', 'NUL', '-w', 'HTTP %{http_code} in %{time_total}s', `http://127.0.0.1:${port}/`], 15000).trim()

  async function reach(when) {
    const s = ask('state'); if (!s) return null
    log(`A ${when}: port ${s.port}, worker pid ${s.pid} ${s.program}, asks itself: ${s.self}`)
    log(`A ${when}: port owner: ` + q.ps(`Get-NetTCPConnection -State Listen -LocalPort ${s.port} | % { $p=Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; "$($_.LocalAddress) pid $($p.ProcessId) $($p.Name) $($p.ExecutablePath) parent $($p.ParentProcessId)" }`).trim())
    const control = createServer((_, r) => r.end('ok')); await new Promise((r) => control.listen(0, '127.0.0.1', r)); const other = control.address().port
    // spawnSync would block this process's own server, so the control is asked by a child without waiting here
    const { execFile } = await import('node:child_process'), c = await new Promise((r) => execFile('curl.exe', ['--noproxy', '*', '-m', '5', '-sS', `http://127.0.0.1:${other}/`], (e, o, x) => r(e ? x : o))); control.close()
    const got = curl(s.port); log(`RESULT A ${when}: curl from Windows to the plugin: ${got} | control, node's own port: ${c} | ${/HTTP 200/.test(got) ? 'REACHABLE' : 'NOT REACHABLE'}`)
    return s
  }
  const pages = () => js(`return Object.entries(g().browserPagesByWorkspace||{}).flatMap(([k,v])=>v.map(p=>[p.id,p.url,p.worktreeId,p.browserRuntimeEnvironmentId??null,p.loadError??null]))`).catch(String)
  let oldId = null
  async function openAll(when) {
    // the selected workspace is the project's own, as in the issue
    log(`${when}: selected ` + J(await js(`const w=Object.values(g().worktreesByRepo).flat().find(x=>x.path.replace(/\\\\/g,'/').endsWith('/'+A.w+'/cw'));if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');if(!A.after)g().setActiveWorktree(w.id);await zz(5000);return [w.id,w.path,w.hostId??null,g().activeWorktreeId]`, { w, after: when.startsWith('after') })))
    if (when.startsWith('after')) { log(`${when}: focused with nothing selected by the test ${J(ask('state')?.focused)}`); log('click on the row ' + await q.click(q.rect(`(()=>{const w=Object.values(g().worktreesByRepo).flat().find(x=>x.path.replace(/\\\\/g,'/').endsWith('/${w}/cw'));return [...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)})()`))); await sleep(5000); log('selected now ' + J(await js(`return g().activeWorktreeId`))); await q.shot('after-row-click') }
    const s = ask('state'); if (!s) return
    log(`${when}: focused, as the plugin sees it ${J(s.focused)}`); const rows = s.workspaces.filter((x) => x.path.replaceAll('\\', '/').includes(`/${w}/cw`)); log(`${when}: workspace.list ${J(rows, 3000)}`)
    const folder = await js(`return (g().folderWorkspaces||[]).map(f=>[f.id,f.name,f.folderPath,f.executionHostId??null])`); log(`${when}: folder workspaces ${J(folder)}; plugin's list of them ${J(s.workspaces.filter((x) => /folder|fwx|grp/.test(J(x))), 2000)}; ORCA_CLI_COMMAND in the plugin ${s.cliCommand}`); const fid = Array.isArray(folder) && folder.find((f) => f[1] === 'fwx')?.[0]
    const id = s.focused?.workspaceId ?? rows[0]?.id, path = rows.find((x) => x.id === id)?.path, after = when.startsWith('after'); if (!after) oldId = id; log(`${when}: id before the move ${oldId}`)
    for (const [name, worktree] of Object.entries({ 'id:<id>': id && `id:${id}`, 'bare id': id, 'path:<path>': path && `path:${path}`, active: 'active', ...(after ? { 'bare id from before the move': oldId, 'id:<id from before the move>': oldId && `id:${oldId}`, 'path:/home': `path:/home/u/${w}/cw` } : {}), 'no --worktree': undefined, 'folder:<id>': fid && `folder:${String(fid).replace(/^folder:/, '')}` })) {
      if (!worktree && name !== 'no --worktree') { log(`${name}: SKIPPED, no value`); continue }
      const a = ask('open', { worktree, ...(dev || !s.cliCommand ? { cli: dev ?? cli } : {}) }); if (!a) continue
      let body = null; try { body = JSON.parse(a.stdout) } catch {}
      const page = body?.result?.browserPageId; let shows = ''
      if (page) { await sleep(5000); shows = orca('browser', 'eval', '--page', page, '--expression', 'document.URL + " " + document.title').text.slice(0, 400) }
      log(`RESULT B ${when}, --worktree ${name} (${worktree ?? '-'}): exit ${a.code}, ${page ? 'TAB ' + page : 'REFUSED'} | ${(a.stdout + ' ' + a.stderr).replace(/\s+/g, ' ').slice(0, 900)} | the page shows: ${shows}`)
      if (page) { log('pages ' + J(await pages())); await q.shot(`${when.replace(/ /g, '-')}-${name.replace(/\W+/g, '-')}`); log('close ' + orca('browser', 'tab', 'close', '--page', page).text.slice(0, 200)) }
    }
  }

  try {
    await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); await globalThis.PK?.welcome()
    const real = await q.mainJs(`const {app}=require('electron');return [app.isPackaged,app.getVersion(),app.getPath('userData')]`).catch(String); log('build ' + J(real) + ', profile for the command so far ' + env.ORCA_USER_DATA_PATH); if (Array.isArray(real)) env.ORCA_USER_DATA_PATH = real[2]
    await step('project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` }))
    await step('folder workspace', () => js(`const r=await g().addRepoPath(A.p+'\\\\in','git');await zz(3000);await g().createProjectGroup('grp','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='grp');await g().moveProjectToGroup(g().repos.find(x=>x.id===r.id),grp.id);await zz(1000);const f=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name:'fwx',folderPath:A.p}).catch(e=>String(e.message));await zz(3000);return f`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\grp` }))
    const first = orca('plugin', 'dev', 'load', DIR), print = first.text.match(/--approve (\S+?)["'\s`]/)?.[1] ?? first.text.match(/"fingerprint":\s*"([^"]+)"/)?.[1]
    log(`load: ${first.text.slice(0, 700)}`); if (print) log('approve: ' + orca('plugin', 'dev', 'load', DIR, '--approve', print).text.slice(0, 500))
    log('firewall rules that name Orca: ' + (q.ps(`Get-NetFirewallApplicationFilter | ? Program -match 'orca' | % { $r=$_ | Get-NetFirewallRule; "$($r.DisplayName) $($r.Direction) $($r.Action) $($_.Program)" }`, 120000).trim() || 'none'))
    await reach('before the move'); await openAll('before the move')
    await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await sleep(6000); await step('moved', () => q.moved(), 2500)
    await reach('after the move'); await openAll('after the move')
    log('plugin logs ' + orca('plugin', 'logs', KEY).text.slice(-3000)); await step('quit', () => q.quitApp())
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} }
}
