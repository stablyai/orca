// #83146: a running Claude chat on a WSL host moves to the newly selected account at its next send. Linux stand-in for the CLI, two made-up accounts, no sign-in
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`, LOG = '/opt/qa-agent/claude-stand-in.jsonl.turns.log'
export const bash = (user, s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', user, '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
export const home = (id) => `/home/u/.local/share/orca/claude-profiles/${id}/home`, ids = { A: 'qa-acct-a', B: 'qa-acct-b' }, sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const up = () => q.running().split(',').includes('qarun')
export function plant(tag) {
  const db = new DatabaseSync(q.stateFiles(tag).find((f) => /profile-state\.db$/.test(f))), row = db.prepare("select * from profile_state_documents where domain='settings'").get(), v = JSON.parse(row.payload)
  v.claudeManagedAccounts = Object.entries(ids).map(([k, id]) => ({ id, email: `${k.toLowerCase()}@example.invalid`, managedAuthPath: home(id), managedAuthRuntime: 'wsl', wslDistro: 'qarun', wslLinuxAuthPath: home(id), authMethod: 'subscription-oauth', organizationUuid: `qa-org-${k.toLowerCase()}`, createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }))
  const text = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
  db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare("update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain='settings'").run(text, rev, sha(text), Date.now()); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close()
}
export async function run(only) {
  app(); q.hold('qarun'); q.buildAgent(); const tag = 'acct', w = 'acct1', out = join(q.bin, 'claude-linux')
  log('build ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-200))
  log('install ' + bash('root', `mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /usr/local/bin`)); log(q.guest('qarun', 'guest-811.sh', w, 'unusedacct', '', ''))
  for (const [k, id] of Object.entries(ids)) { const l = k.toLowerCase(); log(`account ${k} ` + bash('u', `mkdir -p ${home(id)} && printf '%s' '{"oauthAccount":{"emailAddress":"${l}@example.invalid","accountUuid":"qa-${l}","organizationUuid":"qa-org-${l}"}}' > ${home(id)}/.claude.json; ls -A ${home(id)}`)) } log('own login file ' + bash('u', 'ls -l ~/.claude.json; grep -c oauthAccount ~/.claude.json'))
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('add host', () => q.addHost('qarun'), 300)
  await step('add project on the host', () => js(`const r=await g().addRepoPath(A.p,'git',{runtimeEnvironmentId:'wsl:qarun'});await zz(4000);return r&&[r.path,r.executionHostId]`, { p: `/home/u/${w}/cw` })); await sleep(3000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(tag); q.hold('qarun')
  await step('start with the accounts', () => q.startApp(tag, OFF)); await sleep(12000); log('accounts known to the app ' + JSON.stringify(await js(`return g().settings.claudeManagedAccounts?.map(a=>[a.id,a.wslDistro])`)))
  const made = await step('open it', () => openIt(`/home/u/${w}/cw`)); if (!made?.id) throw new Error('SETUP: the project is not listed')
  const lines = () => bash('u', `cat ${LOG} 2>/dev/null`).split('\n').filter(Boolean), alive = () => bash('u', `for p in $(pgrep -x claude); do echo "$p $(tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep ^CLAUDE_CONFIG_DIR=)"; done`).replaceAll('\n', ' ; ')
  let at = 0; const agent = (t) => { const l = lines(); log(`RESULT ${t}\n` + (l.slice(at).map((x) => x.slice(0, 420)).join('\n') || 'no new line') + `\nalive: ${alive()}`); at = l.length }
  const choose = async (k) => { log(`select ${k} ` + JSON.stringify(await js(`const r=await window.api.claudeAccounts.select({accountId:A.id,runtime:'wsl',wslDistro:'qarun'}).catch(e=>'ERR '+e.message);return r`, { id: ids[k] }).catch(String))?.slice(0, 500)); await sleep(10000) }
  const chat = async (t) => { for (let i = 0; i < 4; i++) { const r = await step('new chat', () => q.newChat(t), 500); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) return; await q.shot(`no-card-${i}`); await q.esc(); await sleep(4000) } throw new Error('SETUP: no new chat') }
  const seen = (l) => js(`const b=document.body.innerText;return A.l.map(t=>[t,b.split(t).length-1])`, { l })
  if (only !== 'case2') {
  await choose('A'); await chat('turn-1 one'); await sleep(8000); agent('case 1, chat started on A'); if (!lines().some((x) => x.includes(home(ids.A)))) { await q.shot('setup-wrong'); throw new Error('SETUP: the chat does not run on account A') }
  await choose('B'); agent('case 1, B selected, nothing sent'); await step('send two', () => q.say('turn-1 two', 12000), 500); agent('case 1, "two" sent after switching to B'); log('RESULT case 1 on screen ' + JSON.stringify(await seen(['turn-1 one', 'turn-1 two', 'Finished turn-1']))); await q.shot('case-1')
  await step('send three', () => q.say('turn-1 three', 9000), 300); agent('case 1, one more prompt without a switch (no restart expected)')
  await chat('turn-1 control'); await sleep(6000); agent('control, new chat after the switch')
  }
  await choose('A'); await chat('turn-1 onec'); await sleep(8000); await step('send twoc', () => q.say('turn-1 twoc', 9000), 300); await step('send threec', () => q.say('turn-1 threec', 9000), 300); agent('settled chat on A, three prompts'); await choose('B'); agent('settled chat, B selected, nothing sent'); await step('send fourc', () => q.say('turn-1 fourc', 12000), 300); agent('settled chat, "fourc" sent after switching to B'); await step('send fivec', () => q.say('turn-1 fivec', 9000), 300); agent('settled chat, "fivec" without a switch'); log('RESULT settled chat on screen ' + JSON.stringify(await seen(['turn-1 onec', 'turn-1 twoc', 'turn-1 threec', 'turn-1 fourc', 'turn-1 fivec']))); await q.shot('settled')
  await choose('A'); await chat('turn-1 oneb'); await sleep(8000); agent('case 2, new chat on A'); await step('send quick', () => q.say('turn-1 quick', 8000), 300); agent('case 2, a second prompt, no switch in between'); await step('send long', () => q.say('turn-60 long', 3000), 300); const t0 = Date.now(); await choose('B'); agent('case 2, B selected while the turn runs'); await step('send after', () => q.say('turn-1 after', 6000), 500); await q.shot('case-2-during'); agent(`case 2, "after" sent ${Date.now() - t0} ms into the turn`)
  while (Date.now() - t0 < 90000) await sleep(1000); agent('case 2, the long turn is over'); await step('send last', () => q.say('turn-1 last', 12000), 500); agent('case 2, "last" sent'); log('RESULT case 2 on screen ' + JSON.stringify(await seen(['turn-1 oneb', 'turn-60 long', 'turn-1 after', 'turn-1 last']))); await q.shot('case-2')
  log(await q.stopDistro('qarun')); await sleep(20000); if (up()) log('SETUP: the distro does not stay stopped, last check not run'); else { await choose('A'); let on = null; for (const t = Date.now(); Date.now() - t < 40000 && on === null; await sleep(300)) if (up()) on = Date.now() - t; log(`RESULT account selected with the distro stopped: ${on === null ? 'does not start it in 50 s' : `the distro runs, seen ${on} ms after the 10 s wait`}`) }
  await q.killApp().catch(() => ''); process.exit(0)
}
