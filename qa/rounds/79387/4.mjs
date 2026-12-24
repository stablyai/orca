import * as q from '../../lib.mjs'
const { step, log, js, wsl, guest, cmd } = q
// gr: a Git folder added through R: as a plain folder, so its chat keeps the letter and still has file checkpoints
for (const d of ['qarun', 'qastop']) guest(d, 'guest-content.sh', d, 'gr')
log(q.ps("New-Item -ItemType Directory -Force C:\\decoy\\home\\u\\w4\\gr | Out-Null; Set-Content C:\\decoy\\home\\u\\w4\\gr\\a.txt 'win base'; cd C:\\decoy\\home\\u\\w4\\gr; git init -q -b main; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm init; git status -s"))
wsl('--terminate', 'qastop'); q.hold('qarun')
log(cmd('net use & subst'))
await step('start app', () => q.startApp())
await step('remove fzf (not movable: subst letter)', () => q.removeProject('fzf'))
await step('host off for new local project', () => q.setBridge(false))
const r = await step('add gr', () => q.addProject('R:\\home\\u\\w4\\gr', 'folder'))
await step('open gr', () => q.openWorkspace(r.id)); await step('chat gr', () => q.newChat('turn-1 edit-1')); await step('say gr', () => q.say('turn-1 edit-2'))
await step('hosts on', () => q.setBridge(true)); await q.sleep(5000)
await step('move gr', () => q.moveAll('qarun'), 4000)
await q.leaveSettings(); await q.sleep(3000)
await step('open gr', () => q.openMoved('gr')); await step('say m1', () => q.say('turn-1 edit-m1', 12000)); await step('say m2', () => q.say('turn-1 edit-m2', 7000))
log(q.snap('qarun')); await step('rewind m2 gr', () => q.rewind('edit-m2')); log(q.snap('qarun')); log(q.agentTail(9))
await step('moved section', () => q.moved(), 3000)
await step('quit', () => q.quitApp())
