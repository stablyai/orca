import { beginBotSwitch, openBotSwitchJournal } from './bot-switch-journal'
import { reconcileSwitchHome } from '../runtime/agent-session/installation/bot-switch-recovery'
import { chatSelection, botSwitchLaunch } from './bot-provider-coordination'
import { BotChatTargets } from '../../shared/rpc-contract/bots-params'
import { link, mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem, serializeBotHomeWrite, writeBotHome } from './bot-home'
import {
  saveBotHomeChange,
  StaleBotSetupError,
  UncertainBotSwitchError,
  type BotStore
} from './bot-controller-store'

it('leaves the previous Home marker intact when flushing staged chats fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-switch-'))
  try {
    let marker = 'original'
    let failing = true
    const store = {
      getRecord: () => null,
      updateRecord: async () => {
        throw new Error('unexpected update')
      },
      flushBotSwitch: async () => {
        if (failing) {
          throw new Error('disk full')
        }
      }
    }
    await openBotSwitchJournal(store, root)
    const batch = await beginBotSwitch(store, 'bot', [
      { session: 'side', provider: 'codex', before: null, planned: { agent: 'claude' } }
    ])
    if (!batch) {
      throw new Error('Missing switch')
    }
    await expect(
      batch.save(async () => {
        marker = batch.id
      })
    ).rejects.toThrow('disk full')
    expect(marker).toBe('original')
    failing = false
    await batch.finish(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('retains staged model and permissions when changing only effort', () => {
  const previous = {
    agent: 'claude',
    permissionMode: 'ask',
    options: { model: 'example', effort: 'medium' }
  }
  expect(
    chatSelection('codex', { agent: 'claude', effort: 'low' }, previous).targetSelection
  ).toEqual({ ...previous, options: { model: 'example', effort: 'low' } })
  expect(chatSelection('codex', { agent: 'gemini' }, previous).targetSelection).toEqual({
    agent: 'gemini'
  })
})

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
    const save = (filesystem = localBotHomeFilesystem, switchSignal?: AbortSignal) =>
      saveBotHomeChange(
        { filesystem, botsRoot: () => root },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the store read, save and flush ports participate in a Home write.
        store as unknown as BotStore,
        initial.id,
        'owner',
        {
          sessionId: 'home',
          agent: 'claude',
          expectedSetup: initial,
          switchCommit: commit,
          switchSignal
        },
        { agent: 'claude', launch: null }
      )
    await expect(save()).rejects.toBeInstanceOf(StaleBotSetupError)
    current.paused = false
    await expect(save(localBotHomeFilesystem, AbortSignal.abort())).rejects.toBeInstanceOf(
      StaleBotSetupError
    )
    const metadata = join(root, initial.id, 'bot.json')
    const original = await readFile(metadata, 'utf8')
    await expect(save({ ...localBotHomeFilesystem, readText: async () => null })).rejects.toThrow(
      'bot_home_unverified'
    )
    expect(persisted.providerSwitchCommit).toBeUndefined()
    await expect(
      save({
        ...localBotHomeFilesystem,
        replaceBytes: async (path, bytes) => {
          await localBotHomeFilesystem.replaceBytes(path, bytes)
          if (path === metadata && Buffer.from(bytes).toString().includes('claude')) {
            throw new Error('Home write interrupted')
          }
        }
      })
    ).rejects.toThrow('Home write interrupted')
    expect(await readFile(metadata, 'utf8')).toBe(original)
    expect(persisted.providerSwitchCommit).toBeUndefined()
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

it('distinguishes an explicit effort reset from omission on the same provider', () => {
  const bot = makeTestBot({
    agent: 'codex',
    launch: { model: 'example', options: { effort: 'high', serviceTier: 'fast' } }
  })
  const change = { agent: 'codex', scope: 'bot', sessionId: 'home', revision: 'a'.repeat(64) }
  const reset = BotChatTargets.parse({ change: { ...change, resetEffort: true } }).change!
  const home = { effort: 'medium' }
  expect(botSwitchLaunch(bot, change, home)).toEqual(bot.launch)
  expect(botSwitchLaunch(bot, reset, home)).toEqual({
    model: 'example',
    options: { serviceTier: 'fast' }
  })
})

it('repairs the Home provider on restart before retiring the interrupted switch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-switch-'))
  try {
    const initial = makeTestBot({ id: 'test', folder: 'test', agent: 'codex' })
    const store = {
      getRecord: () => null,
      flushBotSwitch: async () => {},
      updateRecord: async () => {
        throw new Error('unexpected update')
      }
    }
    await openBotSwitchJournal(store, root)
    expect(await beginBotSwitch(store, initial.id, [])).not.toBeNull()
    const home = join(root, initial.folder)
    await writeBotHome(localBotHomeFilesystem, home, {
      ...initial,
      agent: 'claude',
      avatarRevision: 7
    })
    // An in-place rewrite would also modify the old file via its second name.
    const previous = join(root, 'before-repair.json')
    await link(join(home, 'bot.json'), previous)
    const journal = join(root, 'bot-provider-switch.json')
    await openBotSwitchJournal({ ...store }, root, undefined, undefined, undefined, async (id) => {
      expect(id).toBe(initial.id)
      await readFile(journal)
      await reconcileSwitchHome(() => initial, root)
    })
    expect(JSON.parse(await readFile(join(home, 'bot.json'), 'utf8'))).toMatchObject({
      agent: 'codex',
      avatarRevision: 7
    })
    expect(JSON.parse(await readFile(previous, 'utf8')).agent).toBe('claude')
    await expect(readFile(journal)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reads the bot after a queued owner edit and preserves the newer Home metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-switch-'))
  try {
    let saved = makeTestBot({ id: 'test', folder: 'test', agent: 'codex' })
    const home = join(root, saved.folder)
    await writeBotHome(localBotHomeFilesystem, home, saved)
    const edit = serializeBotHomeWrite(root, async () => {
      const updated = { ...saved, agent: 'claude' as const, avatarRevision: 9 }
      await writeBotHome(localBotHomeFilesystem, home, updated)
      saved = updated
    })
    const repair = reconcileSwitchHome(() => {
      expect(saved.agent).toBe('claude')
      return saved
    }, root)
    await Promise.all([edit, repair])
    expect(JSON.parse(await readFile(join(home, 'bot.json'), 'utf8'))).toMatchObject({
      agent: 'claude',
      avatarRevision: 9
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
