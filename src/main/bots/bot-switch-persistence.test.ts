import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import {
  saveBotHomeChange,
  StaleBotSetupError,
  UncertainBotSwitchError,
  type BotStore
} from './bot-controller-store'

it('rejects a newly paused bot and distinguishes a failed rollback from a durable one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-switch-'))
  try {
    const initial = makeTestBot({
      id: 'test',
      folder: 'test',
      agent: 'codex',
      chatAgent: 'codex',
      chatSessionId: 'home'
    })
    await writeBotHome(localBotHomeFilesystem, join(root, initial.id), initial)
    let current = { ...initial, paused: true }
    let persisted = initial
    let rollbackBlocked = true
    const commit = '866d2778-2d7b-42a2-8996-16eb1c4494df'
    const store = {
      getBots: () => [current],
      saveBot: (next: typeof initial) => {
        current = { ...next, paused: !!next.paused }
      },
      flushPendingOrThrowAsync: async () => {
        if (!current.providerSwitchCommit && rollbackBlocked) {
          throw new Error('rollback blocked')
        }
        persisted = current
        if (current.providerSwitchCommit) {
          throw new Error('post-write failure')
        }
      }
    }
    const save = () =>
      saveBotHomeChange(
        { filesystem: localBotHomeFilesystem, botsRoot: () => root },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the store read, save and flush ports participate in a Home write.
        store as unknown as BotStore,
        initial.id,
        'owner',
        { sessionId: 'home', agent: 'claude', expectedSetup: initial, switchCommit: commit },
        { agent: 'claude', launch: null }
      )
    await expect(save()).rejects.toBeInstanceOf(StaleBotSetupError)
    current.paused = false
    await expect(save()).rejects.toBeInstanceOf(UncertainBotSwitchError)
    expect(persisted.providerSwitchCommit).toBe(commit)
    expect(current.providerSwitchCommit).toBeUndefined()
    rollbackBlocked = false
    await expect(save()).rejects.toThrow('post-write failure')
    expect(persisted.agent).toBe('codex')
    expect(persisted.providerSwitchCommit).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
