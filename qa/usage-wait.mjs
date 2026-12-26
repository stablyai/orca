// #84320: chats that hit their usage limit are continued by Orca after the reset; a stopped distro must not be started for it. Stand-in agents only
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { U, add, begin, cases, js, log, q, step, verdict } from './mv.mjs'
import { linuxAgent } from './paired.mjs'
import { select } from './spellings.mjs'
const W = 'usage', TAG = 'uw', CX = U(W, 'cx'), WIN = 'C:\\qa-usage\\wp', J = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const up = () => /qarun\s+Running/.test(q.wsl('-l', '-v')), CONT = /Continue where you left off/
const distro = () => q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', 'cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null; true').split('\n').filter((x) => x.trim())
const windows = () => { try { return q.agentLogAll().filter((x) => /qa-usage|usage.cx/i.test(x)) } catch { return [] } }
// a chat on a \\wsl.localhost folder runs its agent on Windows (runtime windows-host), so the project is told by the folder
const linux = () => [...distro(), ...windows().filter((x) => /usage.cx/i.test(x))], ownWin = () => windows().filter((x) => /qa-usage/i.test(x))
const page = async (p, t) => { await select(p); await js(`const t=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>t.contentType==='agent-session');if(t)g().activateTab?.(t.id);await zz(4000);return 1`); const r = await js(`return [...document.querySelectorAll('[data-native-chat-root]')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(-500))`); await q.shot(t); log(`CHAT ${t}: ${J(r)}`); return r }
async function go() {
  await begin(TAG, W, ['cx'], async () => { log('windows agent ' + q.buildAgent()); linuxAgent() })
  mkdirSync(WIN, { recursive: true }); writeFileSync(join(WIN, 'a.txt'), 'base\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) execFileSync('git', a, { cwd: WIN })
  const cx = await add(CX), win = await add(WIN); if (!cx?.id || !win?.id) throw new Error('SETUP: a project was not added')
  log('settings ' + J(await js(`await g().updateProject('repo:'+A.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().updateSettings({nativeChatAutoContinueAfterUsageLimit:true,nativeChatAutoContinueAfterUsageLimitDefaultedOn:true});await zz(3000);const s=g().settings;return [s.nativeChatAutoContinueAfterUsageLimit,s.automaticAccountSwitching]`, { id: cx.id })))
  const T0 = Date.now() + 330000, limit = () => `limit-${Math.ceil((T0 - Date.now()) / 1000)}`
  for (const [p, t] of [[CX, 'wsl'], [WIN, 'win']]) { await select(p); log(`new chat ${t} ` + J(await q.newChat('turn-1 edit-1'), 700)); await q.sleep(5000); log(`limit ${t} ` + J(await q.say(limit(), 9000), 700)); await page(p, 'limited-' + t) }
  const l0 = linux(), w0 = ownWin(); log(`agents before the stop\n${l0.slice(-8).join('\n')}\n--\n${w0.slice(-8).join('\n')}`)
  if (!l0.some((x) => /LIMIT resets/.test(x)) || !w0.some((x) => /LIMIT resets/.test(x))) throw new Error('SETUP: not both chats hit the limit in their own place')
  await select(WIN); log('stop ' + q.wsl('--terminate', 'qarun')); await q.sleep(5000); if (up()) throw new Error('SETUP: the distro runs right after the stop'); const left = T0 - Date.now(); log(`stopped, ${Math.round(left / 1000)} s before the reset`); if (left < 30000) throw new Error('SETUP: stopped too late')
  let early = null, late = null, cont = null
  while (Date.now() < T0 + 200000) { await q.sleep(3000); const s = Math.round((Date.now() - T0) / 1000); if (up()) { if (s < 0) early = s; else late = s; log(`DISTRO RUNS at ${s} s from the reset`); break } if (cont === null && ownWin().slice(w0.length).some((x) => CONT.test(x))) { cont = s; log(`the Windows chat was continued at ${s} s`) } }
  await q.shot('after-reset'); log('distros ' + q.wsl('-l', '-v').replace(/\s+/g, ' '))
  if (early !== null) { const x = linux().slice(l0.length); return verdict('the distro stayed stopped until the reset', null, `it ran at ${early} s, before the reset, so something else started it; agent ${J(x)}`) }
  verdict('Windows chat is continued after the reset', cont !== null, { cont, log: ownWin().slice(w0.length) }); verdict('the stopped distro is not started for the continue', late === null, { startedAt: late })
  if (late !== null) { await q.sleep(30000); log('RESULT started by Orca, agent in the distro: ' + J(linux().slice(l0.length))); return }
  await page(CX, 'waiting-wsl'); await q.sleep(5000); verdict('looking at the waiting chat does not start it either', !up()); if (up()) return; await select(WIN)
  const t1 = Date.now(); q.hold('qarun'); let got = null; while (Date.now() - t1 < 240000 && got === null) { await q.sleep(5000); if (linux().slice(l0.length).some((x) => CONT.test(x))) got = Math.round((Date.now() - t1) / 1000) }
  await q.sleep(60000); const all = linux().slice(l0.length); verdict('after the user started the distro the chat is continued once', got !== null && all.filter((x) => /PROMPT/.test(x) && CONT.test(x)).length === 1, { afterSeconds: got, all }); await page(CX, 'continued-wsl')
}
export async function run() { await cases(['limited chats, distro stopped before the reset', go]) }
