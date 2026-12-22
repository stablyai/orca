import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import { localBotHomeFilesystem } from './bot-home'
import { createBotTurnContext } from './bot-turn-context'
import { TAKEN } from './bot-turn-rules.test-fixture'

const HELLO: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
}
const MAIL: AgentJournalMessageItem = {
  ...HELLO,
  from: { kind: 'agent', senders: [], orchestration: null }
}
const SOUL = 'Watch the invented deploys.'
const MEMORY = '- 2026-11-01 ships on Fridays'

let root: string
let home: string
let away: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-missing-home-'))
  home = join(root, 'home')
  away = join(root, 'away')
  await mkdir(join(home, 'memory'), { recursive: true })
  await writeFile(join(home, 'SOUL.md'), SOUL)
  await writeFile(join(home, 'MEMORY.md'), MEMORY)
  await writeFile(join(home, 'memory', 'deploys.md'), 'Freeze on Fridays.')
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** A running chat over the real files; `send` answers what its next turn carries. */
async function chat(kind: 'person' | 'mail' = 'person') {
  const context = createBotTurnContext(localBotHomeFilesystem)
  let recordedKeys: AgentSessionBotContextKeys | undefined
  let recordedRules: string | null = null
  const launch = async (resumed: boolean) => {
    const [soul, memory] = await Promise.all(
      ['SOUL.md', 'MEMORY.md'].map((name) => localBotHomeFilesystem.readText(join(home, name)))
    )
    context.launched(
      'chat',
      'assistant',
      home,
      { soul, memory },
      !resumed,
      { block: '', name: 'Ada', delivered: !resumed, rebuilt: false, recorded: recordedRules },
      resumed,
      recordedKeys
    )
  }
  const send = async (): Promise<string | null> => {
    const plan =
      kind === 'person'
        ? await context.plan('chat', HELLO, undefined)
        : ((await context.launchUpdate?.('chat', MAIL, undefined)) ?? null)
    recordedKeys = { ...recordedKeys, ...plan?.botContextKeys }
    recordedRules = plan?.instructionsKey ?? recordedRules
    plan?.given(TAKEN)
    return plan?.text || null
  }
  await launch(false)
  const launched = context.launchedInstructions?.('chat')
  recordedKeys = launched?.botContextKeys
  recordedRules = launched?.key ?? null
  // The first turn takes memory/ as seen.
  await send()
  return { send, resume: () => launch(true), compact: () => context.compacted?.('chat') }
}

it.each(['person', 'mail'] as const)(
  'a %s turn says nothing while the home is gone, and only what changed once it is back',
  async (kind) => {
    const { send, resume } = await chat(kind)
    await rename(home, away)
    expect(await send()).toBeNull()
    await resume()
    expect(await send()).toBeNull()

    await rename(away, home)
    expect(await send()).toBeNull()

    await rename(home, away)
    expect(await send()).toBeNull()
    await writeFile(join(away, 'SOUL.md'), 'Watch the invented releases.')
    await writeFile(join(away, 'memory', 'deploys.md'), 'Freeze on Thursdays.')
    await rename(away, home)
    const back = await send()
    expect(back).toContain('Watch the invented releases.')
    expect(back).toContain('memory/deploys.md')
    expect(back).not.toContain('MEMORY.md')
    expect(await send()).toBeNull()
  }
)

it('a compaction while the home is gone resends the files once it is back', async () => {
  const { send, compact } = await chat()
  await rename(home, away)
  compact()
  expect(await send()).toBeNull()
  await rename(away, home)
  const back = await send()
  expect(back).toContain(SOUL)
  expect(back).toContain(MEMORY)
  expect(await send()).toBeNull()
})

it('a file that cannot be read says nothing, while a change to the other one is sent', async () => {
  const { send } = await chat()
  // A folder in its place: there, but unreadable on every platform.
  await rm(join(home, 'SOUL.md'))
  await mkdir(join(home, 'SOUL.md'))
  expect(await send()).toBeNull()
  await writeFile(join(home, 'MEMORY.md'), `${MEMORY}\n- 2026-11-02 likes tea`)
  const sent = await send()
  expect(sent).toContain('likes tea')
  expect(sent).not.toContain('SOUL.md')

  await rm(join(home, 'SOUL.md'), { recursive: true })
  await writeFile(join(home, 'SOUL.md'), SOUL)
  expect(await send()).toBeNull()
})

it('a delayed turn that could not read a file leaves what was given meanwhile', async () => {
  const context = createBotTurnContext(localBotHomeFilesystem)
  const rules = { block: '', name: 'Ada', delivered: true, rebuilt: false, recorded: null }
  const files = { soul: SOUL, memory: MEMORY }
  context.launched('chat', 'assistant', home, files, true, rules, false)
  await rm(join(home, 'SOUL.md'))
  await mkdir(join(home, 'SOUL.md'))
  await writeFile(join(home, 'MEMORY.md'), `${MEMORY}\n- 2026-11-02 likes tea`)
  const delayed = await context.plan('chat', HELLO, undefined)

  await rm(join(home, 'SOUL.md'), { recursive: true })
  await writeFile(join(home, 'SOUL.md'), 'Watch the invented releases.')
  const newer = await context.plan('chat', HELLO, undefined)
  newer?.given(TAKEN)
  delayed?.given(TAKEN)
  expect(delayed?.botContextKeys).not.toHaveProperty('soul')
  expect((await context.plan('chat', HELLO, undefined))?.text || null).toBeNull()
})

it.each(['emptied', 'deleted'])('a SOUL.md %s in a home that is there is sent', async (how) => {
  const { send } = await chat()
  await (how === 'emptied' ? writeFile(join(home, 'SOUL.md'), '') : rm(join(home, 'SOUL.md')))
  expect(await send()).toContain('Your SOUL.md was updated')
  expect(await send()).toBeNull()
})
