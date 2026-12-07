import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizePersistedBots } from '../../shared/bot-types'
import { applyBotUpdates, BotCreate, BotUpdate } from '../../shared/rpc-contract/bots-params'
import { localBotHomeFilesystem as fs, writeBotHome } from './bot-home'
import { newBotRecord } from './bot-new-record'
import { botStartOptions, botWorkerLaunchSeedOptions } from './bot-start-options'
import { makeTestBot } from './bot.test-fixture'

describe('bot workerLaunch config persistence and sanitization', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-worker-launch-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('round-trips workerLaunch through BotCreate, newBotRecord, persistence, and bot.json', async () => {
    const create = BotCreate.parse({
      name: 'Coordinator',
      agent: 'antigravity',
      launch: { model: 'gemini-3-flash', options: { effort: 'low' } },
      workerLaunch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })
    const created = {
      ...newBotRecord(create, 100),
      folder: 'coordinator',
      folderWorkspaceId: 'fw-coord'
    }
    expect(created.launch).toEqual({ model: 'gemini-3-flash', options: { effort: 'low' } })
    expect(created.workerLaunch).toEqual({ model: 'gemini-4-neon', options: { effort: 'high' } })

    const [reloaded] = normalizePersistedBots(JSON.parse(JSON.stringify([created])))
    expect(reloaded?.workerLaunch).toEqual({ model: 'gemini-4-neon', options: { effort: 'high' } })
    expect(reloaded?.launch).toEqual({ model: 'gemini-3-flash', options: { effort: 'low' } })

    const folder = join(root, 'coordinator')
    await writeBotHome(fs, folder, created)
    const written = JSON.parse(await readFile(join(folder, 'bot.json'), 'utf8'))
    expect(written.workerLaunch).toEqual({ model: 'gemini-4-neon', options: { effort: 'high' } })

    const cleared = applyBotUpdates(created, { workerLaunch: null })
    expect(cleared.workerLaunch).toBeUndefined()
    expect(cleared.launch).toEqual({ model: 'gemini-3-flash', options: { effort: 'low' } })

    await writeBotHome(fs, folder, cleared)
    const afterClear = JSON.parse(await readFile(join(folder, 'bot.json'), 'utf8'))
    expect(afterClear).not.toHaveProperty('workerLaunch')
  })

  it('sanitizes malformed persisted workerLaunch to undefined and rejects invalid RPC updates', () => {
    const raw = JSON.parse(
      JSON.stringify([
        {
          ...makeTestBot({ id: 'bot-malformed', agent: 'claude' }),
          workerLaunch: { model: 'claude-opus-4-6', extraUnknownKey: true }
        }
      ])
    )
    const [loaded] = normalizePersistedBots(raw)
    expect(loaded?.id).toBe('bot-malformed')
    expect(loaded?.workerLaunch).toBeUndefined()

    expect(
      BotUpdate.safeParse({
        botId: 'bot-1',
        updates: { workerLaunch: { model: 'bad\0model' } }
      }).success
    ).toBe(false)
    expect(
      BotCreate.safeParse({
        name: 'Bad',
        workerLaunch: { model: 'claude-opus-4-6', unexpected: 'nope' }
      }).success
    ).toBe(false)
    expect(
      BotUpdate.safeParse({
        botId: 'bot-1',
        updates: { workerLaunch: null }
      }).success
    ).toBe(true)
  })

  it('clears workerLaunch on agent change unless a new workerLaunch is supplied', () => {
    const bot = makeTestBot({
      agent: 'claude',
      launch: { model: 'claude-sonnet-4-6', options: { effort: 'low' } },
      workerLaunch: { model: 'claude-opus-4-6', options: { effort: 'high' } }
    })

    const switched = applyBotUpdates(bot, { agent: 'codex' })
    expect(switched.launch).toBeUndefined()
    expect(switched.workerLaunch).toBeUndefined()

    const switchedWithNew = applyBotUpdates(bot, {
      agent: 'codex',
      workerLaunch: { model: 'gpt-5.2-codex', options: { effort: 'high' } }
    })
    expect(switchedWithNew.launch).toBeUndefined()
    expect(switchedWithNew.workerLaunch).toEqual({
      model: 'gpt-5.2-codex',
      options: { effort: 'high' }
    })
  })

  it('keeps coordinator launch and workerLaunch independent', () => {
    const bot = makeTestBot({
      agent: 'antigravity',
      launch: { model: 'gemini-3-flash', options: { effort: 'low' } },
      workerLaunch: {
        model: 'gemini-4-neon',
        options: { effort: 'high', permissionMode: 'full-access' }
      }
    })

    expect(botStartOptions(() => ({}), bot, false)).toEqual({
      model: 'gemini-3-flash',
      effort: 'low'
    })
    expect(botWorkerLaunchSeedOptions(bot, 'antigravity')).toEqual({
      model: 'gemini-4-neon',
      effort: 'high'
    })
    expect(botWorkerLaunchSeedOptions(bot, 'codex')).toBeUndefined()
    expect(botWorkerLaunchSeedOptions(makeTestBot({ agent: 'antigravity' }), 'antigravity')).toBe(
      undefined
    )
  })
})
