// #88169: a distro is unregistered and imported again under its name with another default user while Orca runs. Only a throwaway distro on a runner. No agent, the found CLIs are empty scripts
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
import { OFF } from './no-node.mjs'
import { openIt } from './drafts.mjs'
const { log, js, sleep, step } = q, A = 'qaswap', B = 'qarun', TMP = 'qaswapmake', P = `\\\\wsl.localhost\\${A}\\srv\\qa\\proj`, T = join(q.tmp, 'wsl'), J = (x, n = 1500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n)
const on = (d) => q.running().split(',').includes(d), run = (d, c) => { const r = spawnSync('wsl.exe', ['-d', d, '-u', 'root', '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 300000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const load = (d, dir, tar) => { log(`import ${d}: ` + q.sh('wsl.exe', ['--import', d, join(T, dir), tar, '--version', '2'], 600000)); if (!q.wsl('--list', '--quiet').split(/\s+/).includes(d)) throw new Error('SETUP: not imported ' + d) }
/** user with an own home, one CLI in a folder only its profile names and one in ~/.local/bin, which Orca looks up through HOME */
const setUp = (d, user, byPath, byHome) => { const o = run(d, `set -e
command -v git >/dev/null || { apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git >/dev/null; }
useradd -m -u 1000 -s /bin/bash ${user}; printf '[user]\\ndefault=${user}\\n[boot]\\nsystemd=false\\n' > /etc/wsl.conf
h=/home/${user}; mkdir -p $h/qabin $h/.local/bin $h/.agents/skills /srv/qa/proj; echo 'export PATH="$HOME/qabin:$PATH"' > $h/.profile
for x in $h/qabin/${byPath} $h/.local/bin/${byHome}; do printf '#!/bin/sh\\necho 1.0.0\\n' > $x; chmod 755 $x; done
cd /srv/qa/proj; echo one > a.txt; chown -R ${user}: $h /srv/qa; su ${user} -c 'git init -qb main; git add .; git -c user.name=qa -c user.email=qa@example.invalid commit -qm a'; echo READY`); log(`set up ${d} for ${user}: ${o}`); if (!/READY$/.test(o)) throw new Error('SETUP: ' + d); q.wsl('--terminate', d) }
const list = () => js('return await window.api.skills.listWslDistros()').catch((e) => 'ERR ' + e.message)
/** the home folder Orca uses for the distro, read from the folders it looks for skills in; asks up to `ms` */
async function home(t, ms = 90000) { let r; for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(3000)) { r = await js(`return await window.api.skills.discover({runtime:'wsl',wslDistro:A.d,sourceKinds:['home'],refresh:true}).then(x=>x.sources.map(s=>[s.path,s.skippedReason??'']),e=>'ERR '+e.message)`, { d: A }); const u = [...new Set(J(r, 99999).match(/home[\\/]+(alice|bob)/g) ?? [])].map((x) => x.replace(/.*[\\/]/, '')); if (u.length) { log(`HOME ${t}: ${u} ${J(r, 500)}`); return u.join() } } log(`HOME ${t}: no answer ${J(r, 500)}`); return null }
const clis = async (t) => { const r = await js(`return await window.api.preflight.detectAgents({wslDistro:A.d}).catch(e=>'ERR '+e.message)`, { d: A }); log(`CLIS ${t}: ${J(r)}`); return r }
/** looked at from outside once a second, without any call to Orca */
async function quiet(t, s) { let ran = null; const t0 = Date.now(); let n = 0; for (; Date.now() - t0 < s * 1000; await sleep(1000)) { n++; if (on(A)) { ran = Math.round((Date.now() - t0) / 1000); break } } log(`QUIET ${t}: ${n} looks in ${Math.round((Date.now() - t0) / 1000)} s, ${A} ${ran === null ? 'never ran' : `RUNS after ${ran} s: ` + run(A, 'ps -eo pid,etimes,args | tail -15')}, ${B} runs ${on(B)}`); return ran }
const stop = async () => { q.wsl('--terminate', A); for (let i = 0; i < 20 && on(A); i++) await sleep(500); if (on(A)) throw new Error('SETUP: the distro does not stop'); await sleep(2000) }
async function go(control) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on a runner'); const M = control ? ', main' : ', fix', w = 'sw' + Date.now().toString(36).slice(-4), tar = join(T, 'bob.tar'); app()
  load(TMP, TMP, join(T, 'u.wsl')); setUp(TMP, 'bob', 'grok', 'kiro-cli'); log('export ' + q.sh('wsl.exe', ['--export', TMP, tar], 600000)); log('unregister ' + q.wsl('--unregister', TMP)); load(A, A, join(T, 'u.wsl')); setUp(A, 'alice', 'gemini', 'droid'); q.hold(A); q.hold(B)
  await step('start app', () => q.startApp(w, OFF)); await step('settings', q.basics); log('project ' + J(await js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r&&g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P }))); log('opened ' + J(await openIt(P)))
  const h0 = await home('before'), c0 = await clis('before'), l0 = await list(); log('LIST before ' + J(l0)); if (h0 !== 'alice' || !l0.includes?.(A) || !l0.includes(B)) throw new Error('SETUP: Orca does not know alice or a distro')
  const seen = []; let polling = true, last = ''; const poll = (async () => { while (polling) { const at = Date.now(), l = await list(), k = J(l); if (k !== last) { last = k; seen.push({ at, l }); log('LIST ' + k) } await sleep(500) } })()
  try {
    log('unregister ' + q.wsl('--terminate', A) + q.wsl('--unregister', A)); const gone = Date.now(); let lost = null, why
    for (; Date.now() - gone < 120000 && lost === null; await sleep(4000)) { why = await js(`return await window.api.fs.readDir({dirPath:A.p}).then(x=>x.length+' entries',e=>'ERR '+e.message)`, { p: P }); await sleep(1000); const x = seen.find((s) => s.at >= gone && Array.isArray(s.l) && !s.l.includes(A)); if (x) lost = x.at } log(`FORGOTTEN ${lost === null ? 'never' : (lost - gone) / 1000 + ' s after unregister'}; reading its folder says ${J(why)}`); await q.shot('forgotten'); if (lost === null) throw new Error('SETUP: Orca did not notice that the distro is gone')
    load(A, A + '-new', tar); const imported = Date.now(); if (on(A)) await stop(); let back = null, ran = null; for (; Date.now() - imported < 180000 && back === null; await sleep(1000)) { if (ran === null && on(A)) ran = Math.round((Date.now() - imported) / 1000); back = seen.find((s) => s.at >= imported && Array.isArray(s.l) && s.l.includes(A))?.at ?? null }
    const all = seen.filter((s) => s.at >= gone), info = { lists: all.map((s) => [Math.round((s.at - gone) / 1000), s.l]), forgottenAfterUnregister: (lost - gone) / 1000, listedAfterImport: back && (back - imported) / 1000, listedAfterForgotten: back && (back - lost) / 1000, startedWhileWaiting: ran }
    verdict(`2${M}: ${B} stays in the list all the time`, all.length ? all.every((s) => Array.isArray(s.l) && s.l.includes(B)) : null, info); verdict(`2${M}: the new distro is listed again and was not started for it`, back !== null && ran === null, info)
  } finally { polling = false; await poll }
  await stop(); const a = await quiet(`${M} home not asked for since the import`, 170); verdict(`3a${M}: the stopped new distro is not started, its home was not asked for since the import`, a === null, { startedAfter: a })
  if (!on(A)) q.hold(A); log('in the new distro: ' + run(A, 'cat /etc/wsl.conf; ls /home')); const h1 = await home('after the import'), out = q.wsl('-d', A, '--', 'whoami').trim(); if (control) verdict('1, main: Orca still uses the home of alice (the fault)', h1 === 'alice' && out === 'bob' ? true : null, { orca: h1, distro: out }); else verdict('1, fix: Orca uses the home of bob without a restart', h1 === null || out !== 'bob' ? null : h1 === 'bob', { orca: h1, distro: out })
  const c1 = await clis('after the import'), has = (l, x) => Array.isArray(l) && l.includes(x), base = has(c0, 'gemini'), info4 = { alice: c0, bob: c1, wanted: 'grok through PATH, kiro through HOME' }, good = has(c1, 'grok') && has(c1, 'kiro'); await js(`return await window.api.preflight.refreshAgents({wslDistro:A.d}).then(x=>x.agents,e=>'ERR '+e.message)`, { d: A }).then((x) => { log('CLIS after a refresh by hand ' + J(x)); info4.refreshed = x })
  const seenRight = has(info4.refreshed, 'grok') && has(info4.refreshed, 'kiro'); if (control) { verdict('4, main: a command in the new distro still gets the PATH and HOME of alice (the fault)', base && seenRight && !has(c1, 'grok') && !has(c1, 'kiro') ? true : null, info4); log(`LOOK 4, main: PATH and HOME are ${good ? 'the new ones' : 'NOT the new ones'}`) } else verdict('4, fix: a command in the new distro gets the PATH and HOME of bob', base && seenRight ? good : null, info4)
  await stop(); const b = await quiet(`${M} home known`, 150); verdict(`3b${M}: stopped again with its home known, it is not started`, b === null, { startedAfter: b }); await q.shot('end') }
export const runSwap = (control) => cases(['distro imported again with another user', () => go(control)])
