// seed.mjs: made-up repositories and two profiles, made once by today's app (core in main) and used by every side.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { completedOnboardingProfile } from '../../config/scripts/performance/fleet-gate/fleet-gate-synthetic-seed.mjs'
import { createChatBurst, pointClaudeAtStub } from '../../config/scripts/performance/fleet-gate/fleet-gate-launch-burst.mjs'
import { idleLiveChatCount } from '../../config/scripts/performance/fleet-gate/fleet-gate-chat-memory.mjs'
import * as l from './lib.mjs'
const { must, sleep, sh, LAB, UD, HOME, REPOS, STUB, ROOT } = l
const PROJECTS = 20, ROUNDS = 15
fs.rmSync(LAB, { recursive: true, force: true }); fs.mkdirSync(REPOS, { recursive: true }); fs.mkdirSync(STUB, { recursive: true })
// The repo's own stand-in Claude; its streaming turn ends by itself after 5 minutes, like a real turn.
const src = fs.readFileSync(`${ROOT}/tests/e2e/fixtures/structured-claude-stub.cjs`, 'utf8'); must(src.includes('STREAM_LOAD_MAX_MS = 600_000'), 'stub changed')
fs.writeFileSync(`${STUB}/stub.cjs`, src.replace('STREAM_LOAD_MAX_MS = 600_000', 'STREAM_LOAD_MAX_MS = 300_000'))
fs.writeFileSync(`${STUB}/claude`, `#!/bin/sh\nexec '${process.execPath}' '${STUB}/stub.cjs' '${STUB}/launches.jsonl' "$@"\n`, { mode: 0o755 })
for (let i = 1; i <= PROJECTS; i++) {
  const r = `${REPOS}/wt-${String(i).padStart(4, '0')}`, g = (...a) => execFileSync('git', ['-C', r, '-c', 'user.name=Lab', '-c', 'user.email=lab@example.invalid', ...a], { stdio: 'ignore' })
  fs.mkdirSync(r, { recursive: true }); g('init', '-q', '-b', 'main')
  for (let f = 0; f < 600; f++) { const d = `${r}/src/area-${f % 30}`; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/file-${f}.ts`, Array.from({ length: 80 }, (_, n) => `export const value${f}x${n} = ${n * f} // project ${i}`).join('\n') + '\n') }
  g('add', '-A'); g('commit', '-qm', 'start')
  for (let c = 0; c < 120; c++) { fs.appendFileSync(`${r}/src/area-${c % 30}/file-${c}.ts`, `export const step${c} = ${c}\n`); g('commit', '-qam', `step ${c}`) }
  for (let f = 200; f < 215; f++) fs.appendFileSync(`${r}/src/area-${f % 30}/file-${f}.ts`, 'export const edited = true\n')
}
async function profile(name, projects, chats) {
  fs.rmSync(`${LAB}/cur`, { recursive: true, force: true }); fs.mkdirSync(UD, { recursive: true }); fs.mkdirSync(HOME, { recursive: true })
  fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify(completedOnboardingProfile()))
  if (chats) sh(`node ${import.meta.dirname}/history.mjs ${HOME}`)
  const o = await l.launch('main', `${LAB}/seed-${name}.log`)
  await o.page.evaluate(() => window.__store.getState().updateSettings({ terminalGpuAcceleration: 'off' }))
  await pointClaudeAtStub(o.page, `${STUB}/claude`)
  for (let i = 1; i <= projects; i++) await l.addRepo(o.page, i)
  const all = await l.worktrees(o.page); must(all.length === projects, `projects ${all.length}`)
  let made = 0
  for (let r = 0; r < chats; r++) {
    const b = await createChatBurst(o.page, projects, 0, `commands: 12\nlong-reply please, part ${r}`)
    must(b.sessionIds.length === projects, `chats refused: ${JSON.stringify(b.refused.slice(0, 2))}`)
    await l.until('chats done', async () => (await idleLiveChatCount(o.page, b.sessionIds)).done === projects, 180000, 1000)
    for (const w of all) await l.rpc(o.page, 'agentSession.sleepWorkspace', { workspaceId: w.id })
    made += projects; console.log(name, 'chats', made)
  }
  // The saved window: the last project with one quiet terminal.
  const home = all.at(-1); await l.show(o.page, home.id); await sleep(1500)
  const t = await l.rpc(o.page, 'terminal.create', { worktree: `id:${home.id}`, clientMutationId: crypto.randomUUID() })
  await l.showTerminal(o.page, home.id, t.terminal.tabId); await l.until('prompt', async () => /\$/.test(await l.text(o.page)), 30000)
  await sleep(5000); console.log(name, 'dialog', await l.dialogs(o.page)); await o.page.screenshot({ path: `${LAB}/seed-${name}.png` })
  await o.close(); console.log(name, 'made', projects, 'projects', made, 'chats; errors', JSON.stringify(o.errors.slice(0, 8)))
  fs.rmSync(`${UD}/SingletonLock`, { force: true }); fs.renameSync(`${LAB}/cur`, `${LAB}/seed-${name}`)
}
await profile('new', 1, 0); await profile('large', PROJECTS, ROUNDS)
fs.rmSync(`${STUB}/launches.jsonl`, { force: true }); console.log(sh(`du -sm ${LAB}/*`)); process.exit(0)
