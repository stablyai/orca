// #91748: a WSL terminal whose login shell is zsh keeps the Codex home chosen in Orca, whatever .zshrc sets. Made-up account, no Codex installed
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { terminal } from './bridge-drop.mjs'
import { bash } from './account-switch.mjs'
import { cases, verdict } from './mv.mjs'
const { step, log, js, sleep } = q, J = (x, n = 1500) => (JSON.stringify(x) ?? 'undefined').slice(0, n), D = 'qarun', up = () => q.running().split(',').includes('qarun'), tag = 'zsh', w = 'zsh1', U = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw`, ID = 'qa-codex-z', HOME = `/home/u/.local/share/orca/codex-accounts/${ID}/home`, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
function plant() {
  const db = new DatabaseSync(q.stateFiles(tag).find((f) => /profile-state\.db$/.test(f))), v = JSON.parse(db.prepare("select payload from profile_state_documents where domain='settings'").get().payload)
  v.codexManagedAccounts = [{ id: ID, email: 'codex-z@example.invalid', managedHomePath: `\\\\wsl.localhost\\${D}${HOME.replaceAll('/', '\\')}`, managedHomeRuntime: 'wsl', wslDistro: D, wslLinuxHomePath: HOME, createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }]
  const text = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
  db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare("update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain='settings'").run(text, rev, sha(text), Date.now()); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close()
}
const pick = async (id) => { const r = await js(`return await window.api.codexAccounts.select({accountId:A.id,runtime:'wsl',wslDistro:A.d}).then(r=>['ok',r?.activeAccountIdsByRuntime],e=>['ERR',e.message])`, { id, d: D }).catch(String); log(`select ${id} ${J(r, 400)}`); await sleep(6000); return r }
const enter = async () => { const k = await q.win(); await k.press('Enter', 13); k.close() }
/** opens a new terminal tab the way the + button does, runs the given lines in it, returns what came out of the terminal */
async function pane(name, startup) {
  await js(`globalThis.qaRaw=[];globalThis.qaOff?.();globalThis.qaOff=window.api.pty.onData(d=>globalThis.qaRaw.push([d.id??d.ptyId??null,d.data]));return 1`)
  const tab = await js(`const t=g().createTab(g().activeWorktreeId);const id=t?.id??t;if(A.s)g().queueTabStartupCommand(id,{command:A.s});g().setActiveTab?.(id);await zz(12000);return id`, { s: startup ?? null }); await terminal()
  await q.type('echo "qa|$CODEX_HOME|$ORCA_CODEX_HOME|$ZSH_VERSION|$ORCA_SHELL_FEATURES|$BASH_VERSION|" | tee ~/qa-pane.txt'); await enter(); await sleep(4000); await q.type('true'); await enter(); await sleep(3000); await q.shot('zsh-' + name)
  const line = bash('u', 'cat ~/qa-pane.txt; rm -f ~/qa-pane.txt').split('\n').find((l) => l.startsWith('qa|')) ?? '', raw = await js(`return globalThis.qaRaw.map(x=>x[1]).join('')`), [, codex, chosen, zsh, features, bashv] = line.split('|'), marks = Object.fromEntries(['A', 'B', 'C', 'D'].map((m) => [m, String(raw).split(`\u001b]133;${m}`).length - 1]))
  const r = { codex, chosen, zsh, bash: bashv, features, marks, rawChars: String(raw).length }; log(`PANE ${name} tab ${tab} ${J(r)}`); log(`RAW ${name} ` + J(String(raw).slice(-1500), 2500)); return r
}
export async function run({ fixed }) {
  app(); q.hold(D); await cases(['zsh', async () => {
    log('zsh ' + bash('root', `(command -v zsh || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q zsh; }) 2>&1 | tail -2; usermod -s "$(command -v zsh)" u; getent passwd u; zsh --version`))
    log(q.guest(D, 'guest-811.sh', w, 'unusedzsh', '', '')); log('home ' + bash('u', `mkdir -p ${HOME} ~/.codex; printf '%s\\n' 'export CODEX_HOME="$HOME/.codex"' > ~/.zshrc; cat ~/.zshrc; printf '%s' '{"OPENAI_API_KEY":"qa-made-up"}' > ${HOME}/auth.json; ls -A ${HOME}`)); log('stand-in codex ' + bash('root', `printf '%s\\n' '#!/bin/bash' '[ "$1" = --version ] && { echo codex-cli 0.200.0; exit; }' 'exit 1' > /usr/local/bin/codex; chmod 755 /usr/local/bin/codex; codex --version`))
    if (!/zsh/.test(bash('root', 'getent passwd u'))) throw new Error('SETUP: zsh is not the login shell')
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('project', () => q.addProject(U, 'git')); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(); q.hold(D)
    await step('start with the account', () => q.startApp(tag, OFF)); await sleep(10000); log('open ' + J(await step('open it', () => openIt(U)), 300)); log('accounts ' + J(await js(`return g().settings.codexManagedAccounts?.map(a=>[a.id,a.wslDistro])`)))
    const ok = (r) => !!r.zsh && r.rawChars > 0
    await pick(null); const none = await pane('nothing-chosen'); verdict('nothing chosen: CODEX_HOME stays what .zshrc sets', ok(none) ? none.codex === '/home/u/.codex' && !none.chosen : null, none)
    await pick(ID); const one = await pane('chosen'); if (one.chosen !== HOME) { verdict('chosen home', null, { why: 'SETUP: the terminal did not get the chosen home', ...one }); return }
    verdict('chosen home: CODEX_HOME in the terminal is the chosen one', ok(one) ? one.codex === HOME : null, one); verdict('chosen home: OSC 133 marks after a command', ok(one) ? one.marks.D > 0 && one.marks.A > 0 : null, one.marks)
    log('NOTE expected on this build: ' + (fixed ? 'both PASS' : 'both FAIL (control)'))
    const two = await pane('startup-command', 'echo ran-$((40+2)) >> ~/qa-startup.txt'), ran = bash('u', 'cat ~/qa-startup.txt 2>&1').split('\n').filter((l) => l === 'ran-42').length; verdict('startup command: runs exactly once', ran === 1, { ran, ...two })
  }]); await q.quitApp().catch(() => ''); await q.killApp().catch(() => '')
}

/** no account chosen, and the shell's own file names a folder of its own: what the terminal ends up with */
export async function own() {
  app(); q.hold(D); await cases(['own folder', async () => {
    const OWN = '/home/u/own-codex', shell = (n) => bash('root', `usermod -s "$(command -v ${n})" u; getent passwd u`)
    log('zsh ' + bash('root', `(command -v zsh || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q zsh; }) 2>&1 | tail -1; zsh --version`)); log(q.guest(D, 'guest-811.sh', w, 'unusedzsh', '', ''))
    log('files ' + bash('u', `mkdir -p ~/own-codex ~/.codex ${HOME}; printf '%s' '{"OPENAI_API_KEY":"qa-made-up"}' > ${HOME}/auth.json; printf '%s\n' 'export CODEX_HOME="$HOME/own-codex"' > ~/.zshrc; printf '%s\n' 'export CODEX_HOME="$HOME/own-codex"' >> ~/.bashrc; cat ~/.zshrc; tail -1 ~/.bashrc; env -u CODEX_HOME bash -ic 'echo plain bash gives $CODEX_HOME'; env -u CODEX_HOME zsh -ic 'echo plain zsh gives $CODEX_HOME'`))
    const round = async (state) => { for (const n of ['zsh', 'bash']) { log('login shell ' + shell(n)); if (!up()) q.hold(D); const p = await pane(`${n}-${state.replace(/\W+/g, '-')}`), right = n === 'zsh' ? p.zsh : p.bash; verdict(`${n}, ${state}: CODEX_HOME stays the folder that the shell's own file names`, right ? p.codex === OWN : null, p) } }
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('project', () => q.addProject(U, 'git')); log('open ' + J(await openIt(U), 300)); log('accounts ' + J(await js(`return g().settings.codexManagedAccounts??null`))); await round('no account exists')
    await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(); q.hold(D); await step('start with an account', () => q.startApp(tag, OFF)); await sleep(10000); log('open ' + J(await openIt(U), 300)); log('accounts ' + J(await js(`return g().settings.codexManagedAccounts?.map(a=>[a.id,a.wslDistro])`))); await pick(null); await round('an account exists, none chosen')
  }]); await q.quitApp().catch(() => ''); await q.killApp().catch(() => '')
}

/** every combination of shell, own folder, account and startup command; the control only records, so that bash can be compared line by line */
export async function keep({ fixed }) {
  app(); q.hold(D); await cases(['keep', async () => {
    const OWN = '/home/u/own-codex', PLAIN = '/home/u/.codex', shell = (n) => bash('root', `usermod -s "$(command -v ${n})" u; getent passwd u`), LINE = 'export CODEX_HOME="$HOME/own-codex"'
    log('zsh ' + bash('root', `(command -v zsh || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q zsh; }) 2>&1 | tail -1; zsh --version`)); log(q.guest(D, 'guest-811.sh', w, 'unusedzsh', '', ''))
    log('files ' + bash('u', `mkdir -p ~/own-codex ~/.codex ${HOME}; printf '%s' '{"OPENAI_API_KEY":"qa-made-up"}' > ${HOME}/auth.json; cp ~/.bashrc ~/qa-bashrc; ls -A ~`)); log('stand-in codex ' + bash('root', `printf '%s\\n' '#!/bin/bash' '[ "$1" = --version ] && { echo codex-cli 0.200.0; exit; }' 'exit 1' > /usr/local/bin/codex; chmod 755 /usr/local/bin/codex; codex --version`))
    const rc = (own) => log('shell files ' + bash('u', `cp ~/qa-bashrc ~/.bashrc; echo '# qa' > ~/.zshrc; ${own ? `echo '${LINE}' >> ~/.bashrc; echo '${LINE}' >> ~/.zshrc; ` : ''}tail -1 ~/.bashrc; cat ~/.zshrc`))
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('project', () => q.addProject(U, 'git')); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(); q.hold(D)
    await step('start with an account', () => q.startApp(tag, OFF)); await sleep(10000); log('open ' + J(await openIt(U), 300)); log('accounts ' + J(await js(`return g().settings.codexManagedAccounts?.map(a=>[a.id,a.wslDistro])`)))
    const say = (name, value, detail) => fixed ? verdict(name, value, detail) : log(`CONTROL ${name}: ${value}`)
    for (const [id, own] of [[null, true], [null, false], [ID, true]]) {
      const picked = await pick(id); rc(own); if (picked?.[0] !== 'ok') { verdict('select', null, { why: 'SETUP: could not select', picked }); continue }
      for (const n of ['zsh', 'bash']) for (const s of [false, true]) {
        log('login shell ' + shell(n)); if (!up()) q.hold(D); bash('u', 'rm -f ~/qa-startup.txt')
        const name = `${n}, ${id ? 'account chosen' : 'none chosen'}, ${own ? 'own folder in the shell file' : 'no own folder'}${s ? ', startup command' : ''}`, p = await pane(name.replace(/\W+/g, '-'), s ? 'echo ran-$((40+2)) >> ~/qa-startup.txt' : null), good = (n === 'zsh' ? !!p.zsh : !!p.bash) && p.rawChars > 0, ran = s ? bash('u', 'cat ~/qa-startup.txt 2>&1').split('\n').filter((l) => l === 'ran-42').length : null
        log(`ROW ${name} | CODEX_HOME=${p.codex} ORCA_CODEX_HOME=${p.chosen} marks=${J(p.marks)} features=${p.features} startup=${ran}`)
        if (id && p.chosen !== HOME) { verdict(name, null, { why: 'SETUP: the terminal did not get the chosen home', ...p }); continue }
        if (n === 'zsh') { say(`${name}: CODEX_HOME`, good ? p.codex === (id ? HOME : own ? OWN : PLAIN) : null, p); if (id || !s) say(`${name}: ${id ? 'marks' : 'no marks'}`, good ? (id ? p.marks.A > 0 && p.marks.D > 0 : p.marks.A + p.marks.B + p.marks.C + p.marks.D === 0) : null, p) }
        if (s) say(`${name}: runs once`, good ? ran === 1 : null, { ran })
      }
    }
  }]); await q.quitApp().catch(() => ''); await q.killApp().catch(() => '')
}
