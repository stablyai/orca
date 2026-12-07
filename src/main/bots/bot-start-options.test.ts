import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { parseBotJsonLaunch } from '../../shared/bots/bot-launch'
import { localBotHomeFilesystem as fs, readBotHomeLaunch, writeBotHome } from './bot-home'
import { botStartOptions, resolveBotModelSeed } from './bot-start-options'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Pepe',
    hostId: 'local',
    folder: 'pepe',
    folderWorkspaceId: 'fw-pepe',
    agent: 'opencode',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('bot.json model config round-trip', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-model-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('writes and reads back bot.launch model and options via bot.json', async () => {
    const folder = join(root, 'pepe')
    await writeBotHome(
      fs,
      folder,
      makeBot({
        launch: {
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          options: { effort: 'high' }
        }
      })
    )
    const raw = JSON.parse(await readFile(join(folder, 'bot.json'), 'utf8'))
    expect(raw.model).toBe('nvidia/nemotron-3-ultra-550b-a55b')
    expect(raw.launchOptions).toEqual({ effort: 'high' })
    await expect(readBotHomeLaunch(fs, folder)).resolves.toEqual({
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      options: { effort: 'high' }
    })
  })

  it('reads a hand-configured model in bot.json and ignores malformed values', async () => {
    const folder = join(root, 'adrian')
    await writeBotHome(fs, folder, makeBot({ id: 'bot-2', name: 'Adrian', folder: 'adrian' }))
    await writeFile(
      join(folder, 'bot.json'),
      JSON.stringify({
        id: 'bot-2',
        name: 'Adrian',
        agent: 'opencode',
        model: 'kimi/kimi-k3.1-pro'
      })
    )
    await expect(readBotHomeLaunch(fs, folder)).resolves.toEqual({ model: 'kimi/kimi-k3.1-pro' })

    expect(parseBotJsonLaunch({ model: 'bad\0model' })).toBeUndefined()
    expect(parseBotJsonLaunch({ model: '   ' })).toBeUndefined()
    expect(parseBotJsonLaunch({ launch: { model: 'nvidia/nemotron-3.5-super-vl-120b' } })).toEqual({
      model: 'nvidia/nemotron-3.5-super-vl-120b'
    })
  })

  it('preserves a bot.json-only model across rename/avatar rewrites and drops it on agent switch or explicit clear', async () => {
    const folder = join(root, 'adrian')
    const baseBot = makeBot({ id: 'bot-2', name: 'Adrian', folder: 'adrian', agent: 'opencode' })
    await writeBotHome(fs, folder, baseBot)
    await writeFile(
      join(folder, 'bot.json'),
      JSON.stringify({
        id: 'bot-2',
        name: 'Adrian',
        agent: 'opencode',
        model: 'kimi/kimi-k3.1-pro',
        launchOptions: { effort: 'high' }
      })
    )

    // Rename without bot.launch preserves the bot.json-only model and launchOptions.
    await writeBotHome(fs, folder, { ...baseBot, name: 'Adrian V2', avatar: 'mascot:A1' })
    await expect(readBotHomeLaunch(fs, folder)).resolves.toEqual({
      model: 'kimi/kimi-k3.1-pro',
      options: { effort: 'high' }
    })

    // Switching agents drops the previous agent's bot.json-only model.
    await writeBotHome(fs, folder, { ...baseBot, name: 'Adrian V2', agent: 'codex' })
    await expect(readBotHomeLaunch(fs, folder)).resolves.toBeUndefined()

    // Explicit clear (`preserveFileLaunch: false`) removes a bot.json-only model.
    await writeFile(
      join(folder, 'bot.json'),
      JSON.stringify({ id: 'bot-2', name: 'Adrian V2', agent: 'codex', model: 'gpt-5.4' })
    )
    await writeBotHome(fs, folder, { ...baseBot, name: 'Adrian V2', agent: 'codex' }, undefined, {
      preserveFileLaunch: false
    })
    await expect(readBotHomeLaunch(fs, folder)).resolves.toBeUndefined()
  })
})

describe('bot model inheritance precedence', () => {
  const settingsWithDefaults = () => ({
    agentLaunchChoices: {
      opencode: { model: 'settings/agents-default' }
    },
    nativeChatSessionOptions: {
      opencode: { model: 'chat/remembered-default' }
    }
  })

  const settingsWithChatDefaultOnly = () => ({
    nativeChatSessionOptions: {
      opencode: { model: 'chat/remembered-default' }
    }
  })

  it('enforces group override > bot launch > bot.json > home chat > Settings > chat default > agent default', () => {
    const botWithLaunch = makeBot({
      launch: { model: 'bot/store-model', options: { effort: 'high' } }
    })

    // 1. Group override beats bot launch and drops unrelated model options when model differs
    expect(
      resolveBotModelSeed(settingsWithDefaults, botWithLaunch, {
        modelOverride: 'group/override-model',
        botJsonLaunch: { model: 'file/bot-json-model' },
        homeSessionModel: 'home/session-model',
        inheritChatDefault: true
      })
    ).toEqual({
      options: { model: 'group/override-model' },
      model: 'group/override-model',
      source: 'group'
    })

    // 2. Bot store launch beats bot.json and defaults
    expect(
      resolveBotModelSeed(settingsWithDefaults, botWithLaunch, {
        botJsonLaunch: { model: 'file/bot-json-model' },
        inheritChatDefault: true
      })
    ).toEqual({
      options: { model: 'bot/store-model', effort: 'high' },
      model: 'bot/store-model',
      source: 'bot'
    })

    // 3. bot.json model applies when bot.launch has no model
    expect(
      resolveBotModelSeed(settingsWithDefaults, makeBot(), {
        botJsonLaunch: { model: 'file/bot-json-model' },
        homeSessionModel: 'home/session-model',
        inheritChatDefault: true
      })
    ).toEqual({
      options: { model: 'file/bot-json-model' },
      model: 'file/bot-json-model',
      source: 'bot'
    })

    // 4. Home chat model is inherited in group chats when neither bot.launch nor bot.json sets one
    expect(
      resolveBotModelSeed(settingsWithDefaults, makeBot(), {
        homeSessionModel: 'home/session-model',
        inheritChatDefault: true
      })
    ).toEqual({
      options: { model: 'home/session-model' },
      model: 'home/session-model',
      source: 'bot'
    })

    // 5. Group chats inherit user chat default when no bot/Settings default is configured
    expect(
      resolveBotModelSeed(settingsWithChatDefaultOnly, makeBot(), { inheritChatDefault: true })
    ).toEqual({
      options: { model: 'chat/remembered-default' },
      model: 'chat/remembered-default',
      source: 'default'
    })

    // 6. Unattended background runs still ignore remembered chat default (only explicit Settings > Agents)
    expect(botStartOptions(settingsWithChatDefaultOnly, makeBot(), true)).toEqual({})
    expect(botStartOptions(settingsWithDefaults, makeBot(), true)).toEqual({
      model: 'settings/agents-default'
    })

    // 7. With no overrides or defaults anywhere, falls back to agent default
    expect(resolveBotModelSeed(() => ({}), makeBot(), { inheritChatDefault: true })).toEqual({
      options: {},
      model: null,
      source: 'agent-default'
    })
  })

  it('preserves bot.json launchOptions when a group override picks the same model and merges options on foreground starts', () => {
    expect(
      resolveBotModelSeed(settingsWithDefaults, makeBot(), {
        modelOverride: 'file/bot-json-model',
        botJsonLaunch: { model: 'file/bot-json-model', options: { effort: 'high' } },
        inheritChatDefault: true
      })
    ).toEqual({
      options: { model: 'file/bot-json-model', effort: 'high' },
      model: 'file/bot-json-model',
      source: 'group'
    })

    // Foreground start merges bot.launch.options over bot.json.launchOptions without inheriting user default model.
    expect(
      botStartOptions(
        settingsWithDefaults,
        makeBot({ launch: { options: { fastMode: 'true' } } }),
        false,
        { botJsonLaunch: { options: { effort: 'high', fastMode: 'false' } } }
      )
    ).toEqual({
      effort: 'high',
      fastMode: 'true'
    })
  })
})
