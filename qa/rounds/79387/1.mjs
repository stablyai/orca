import * as q from '../../lib.mjs'
const { step, log, wsl, guest, cmd, js } = q
log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`)
log('stand-in agent ' + q.buildAgent())
for (const d of ['qarun', 'qastop']) log(`${d}: ` + guest(d, 'guest-content.sh', d, 'sg', 'rg', 'zg', 'frf', 'fzf'))
wsl('--terminate', 'qastop'); q.hold('qarun')
log(q.ps("foreach($p in 'sg','rg','zg','frf','fzf'){ New-Item -ItemType Directory -Force C:\\decoy\\home\\u\\w4\\$p | Out-Null; Set-Content C:\\decoy\\home\\u\\w4\\$p\\a.txt 'win base' }; (Get-ChildItem C:\\decoy\\home\\u\\w4).Name -join ' '"))
await step('map R: (net use) and S: (subst) to qarun', () => cmd('net use R: \\\\wsl.localhost\\qarun /persistent:no & subst S: \\\\wsl.localhost\\qarun & net use & subst & dir /b R:\\home\\u\\w4 S:\\home\\u\\w4'))
await step('start app', () => q.startApp())
await step('settings', () => js("await g().updateSettings({experimentalWslHosts:false,checkAgentCliUpdates:false,agentCliUpdateMode:'off'});await zz(1000);[...document.querySelectorAll('button')].find(b=>/^Got it$/.test(b.innerText))?.click();return 'ok'"))
const P = [['sg', '\\\\wsl.localhost\\qarun\\home\\u\\w4\\sg', 'git'], ['rg', 'R:\\home\\u\\w4\\rg', 'git'], ['zg', 'S:\\home\\u\\w4\\zg', 'git'], ['frf', 'R:\\home\\u\\w4\\frf', 'folder'], ['fzf', 'S:\\home\\u\\w4\\fzf', 'folder']]
for (const [n, path, kind] of P) {
  const r = await step(`add ${n}`, () => q.addProject(path, kind)); if (!r?.id) { await q.shot('add-' + n); continue }
  await step(`open ${n}`, () => q.openWorkspace(r.id))
  await step(`chat ${n}`, () => q.newChat('turn-1 edit-1'))
  await step(`say ${n}`, () => q.say('turn-1 edit-2')); await q.shot('chat-' + n)
}
log('files\n' + q.snap('qarun')); log('agent\n' + q.agentTail(12))
await step('add host', () => q.addHost('qarun')); await q.shot('host')
