import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { BotUpdate, type BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import * as botAgentChoicesModule from '../runtime/rpc/methods/bots-agent-choices'
import type { HostBotAgentChoices } from '../runtime/rpc/methods/bots-agent-choices'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import * as botHomeModule from './bot-home'
import { prepareBotAgentSetupUpdate } from './bot-agent-setup-validation'
import { makeTestBot } from './bot.test-fixture'

const efforts = (...values: string[]) => values.map((value) => ({ value, label: value }))

const CLAUDE_MODELS: AgentSessionModelOption[] = [
  {
    id: 'claude-sonnet-4-6',
    label: 'Sonnet 4.6',
    isDefault: true,
    efforts: efforts('low', 'medium', 'high'),
    supportsFastMode: false
  },
  {
    id: 'opus',
    resolvedModel: 'claude-opus-4-6',
    label: 'Opus 4.6',
    isDefault: false,
    efforts: efforts('medium', 'high'),
    supportsFastMode: true
  },
  {
    id: 'claude-haiku-4-5',
    label: 'Haiku 4.5',
    isDefault: false,
    efforts: [],
    supportsFastMode: false
  }
]

const AGY_MODELS: AgentSessionModelOption[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    isDefault: true,
    efforts: efforts('low', 'medium', 'high')
  }
]

const CURSOR_MODELS: AgentSessionModelOption[] = [
  { id: 'gpt-5', label: 'GPT-5', isDefault: true, efforts: efforts('low', 'medium', 'high') }
]

const liveCatalog = (models: AgentSessionModelOption[]): AgentSessionModelCatalogResult => ({
  origin: 'probe',
  fetchedAt: 1,
  models,
  fastModeSupport: { supported: true }
})

const makeChoices = (
  runnable: readonly BotAgent[],
  unavailable: HostBotAgentChoices['unavailable'] = {}
): HostBotAgentChoices => ({
  agents: [...runnable],
  defaultAgent: runnable[0],
  newChatAgents: runnable.map((agent) => ({ agent })),
  unavailable
})

function makeHarness(args: {
  bot: Bot
  catalogs?: Partial<Record<string, AgentSessionModelCatalogResult>>
  choices?: HostBotAgentChoices
}) {
  const readCatalog = vi.fn(
    async ({ agent }: { agent: string }): Promise<AgentSessionModelCatalogResult> =>
      args.catalogs?.[agent] ?? { origin: 'unknown' }
  )
  vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue(
    args.choices ?? makeChoices(['claude', 'codex', 'antigravity', 'cursor', 'pi'])
  )
  vi.spyOn(botHomeModule, 'botHomeFolder').mockImplementation((b) => `/bots/${b.folder}`)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime subset exercised by prepareBotAgentSetupUpdate.
  const runtime = {
    bots: { list: () => [args.bot] },
    structuredAgentModelCatalog: async () => ({ read: readCatalog }),
    requireStore: () => ({ getSettings: () => ({}) })
  } as unknown as OrcaRuntimeService
  const prepare = (updates: BotUpdateParams['updates']) =>
    prepareBotAgentSetupUpdate(runtime, args.bot.id, updates)
  return { prepare, readCatalog }
}

afterEach(() => vi.restoreAllMocks())

describe('bot-agent-setup-validation', () => {
  it('enforces the setupEdit wire contract on BotUpdate', () => {
    expect(BotUpdate.safeParse({ botId: 'b1', updates: { setupEdit: {} } }).success).toBe(false)
    expect(
      BotUpdate.safeParse({
        botId: 'b1',
        updates: { setupEdit: { agent: 'codex' }, agent: 'codex' }
      }).success
    ).toBe(false)
    expect(
      BotUpdate.safeParse({
        botId: 'b1',
        updates: { setupEdit: { model: 'opus' }, launch: { model: 'opus' } }
      }).success
    ).toBe(false)
  })

  it('rejects cross-agent models, literal default, nested options.model, and bare Pi models on host', async () => {
    const bot = makeTestBot({ id: 'b1', agent: 'claude' })
    const { prepare } = makeHarness({ bot, catalogs: { claude: liveCatalog(CLAUDE_MODELS) } })

    await expect(prepare({ setupEdit: { model: 'gemini-4-neon-high' } })).rejects.toThrow(
      /not available for claude.*orca agent models --agent claude/
    )
    await expect(prepare({ setupEdit: { model: 'Sonnet 4.6' } })).rejects.toThrow(
      /Did you mean "claude-sonnet-4-6"/
    )
    await expect(prepare({ launch: { model: 'default' } })).rejects.toThrow(/--model default/)
    await expect(
      prepare({ launch: { model: 'claude-sonnet-4-6', options: { model: 'evil' } } })
    ).rejects.toThrow(/nested "model"/)

    const pi = makeHarness({ bot: makeTestBot({ id: 'b-pi', agent: 'pi' }) })
    await expect(pi.prepare({ setupEdit: { model: 'bare-model' } })).rejects.toThrow(/provider\/id/)
    await expect(pi.prepare({ launch: { model: 'bare-model' } })).rejects.toThrow(/provider\/id/)
  })

  it('rejects unavailable agents on switch with reason and available host agents', async () => {
    const bot = makeTestBot({ id: 'b1', agent: 'claude' })
    const { prepare, readCatalog } = makeHarness({
      bot,
      choices: makeChoices(['claude', 'codex'], {
        antigravity: 'not-installed',
        gemini: 'off',
        opencode: 'too-old'
      })
    })
    await expect(prepare({ setupEdit: { agent: 'antigravity' } })).rejects.toThrow(
      /antigravity.*not installed.*Available agents on this host: claude, codex/
    )
    await expect(prepare({ setupEdit: { agent: 'gemini' } })).rejects.toThrow(/turned off/)
    await expect(prepare({ setupEdit: { agent: 'opencode' } })).rejects.toThrow(/too old/)
    expect(readCatalog).not.toHaveBeenCalled()
  })

  it('accepts Claude aliases/resolvedModel, reconciles carried options on raw launch switches, and rejects explicit invalid effort', async () => {
    const bot = makeTestBot({
      id: 'b1',
      agent: 'claude',
      launch: { model: 'claude-opus-4-6', options: { effort: 'high', fastMode: 'true' } }
    })
    const { prepare } = makeHarness({ bot, catalogs: { claude: liveCatalog(CLAUDE_MODELS) } })

    expect((await prepare({ setupEdit: { model: 'opus', effort: 'high' } })).resolve(bot)).toEqual({
      launch: { model: 'opus', options: { effort: 'high', fastMode: 'true' } }
    })
    expect(
      (await prepare({ setupEdit: { model: 'claude-opus-4-6', effort: 'medium' } })).resolve(bot)
    ).toEqual({
      launch: { model: 'claude-opus-4-6', options: { effort: 'medium', fastMode: 'true' } }
    })
    expect(
      (
        await prepare({
          launch: { model: 'claude-haiku-4-5', options: { effort: 'high', fastMode: 'true' } }
        })
      ).resolve(bot)
    ).toEqual({ launch: { model: 'claude-haiku-4-5' } })
    expect(
      (
        await prepare({
          launch: { model: 'claude-sonnet-4-6', options: { effort: 'high', fastMode: 'true' } }
        })
      ).resolve(bot)
    ).toEqual({ launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } } })

    await expect(
      prepare({ launch: { model: 'claude-sonnet-4-6', options: { effort: 'xhigh' } } })
    ).rejects.toThrow(/Supported efforts: low, medium, high/)
    await expect(
      prepare({ setupEdit: { model: 'claude-haiku-4-5', effort: 'high' } })
    ).rejects.toThrow(/does not support reasoning effort/)
    await expect(prepare({ setupEdit: { model: 'opus', effort: 'low' } })).rejects.toThrow(
      /Supported efforts: medium, high/
    )
  })

  it('handles Antigravity and Cursor leveled IDs, drops inherited effort, and rejects conflicting effort', async () => {
    const agyBot = makeTestBot({
      id: 'b1',
      agent: 'antigravity',
      launch: { model: 'gemini-4-neon', options: { effort: 'low' } }
    })
    const agy = makeHarness({ bot: agyBot, catalogs: { antigravity: liveCatalog(AGY_MODELS) } })
    expect(
      (await agy.prepare({ setupEdit: { model: 'gemini-4-neon', effort: 'high' } })).resolve(agyBot)
    ).toEqual({ launch: { model: 'gemini-4-neon', options: { effort: 'high' } } })
    expect(
      (await agy.prepare({ setupEdit: { model: 'gemini-4-neon-high' } })).resolve(agyBot)
    ).toEqual({ launch: { model: 'gemini-4-neon-high' } })
    await expect(
      agy.prepare({ setupEdit: { model: 'gemini-4-neon-high', effort: 'low' } })
    ).rejects.toThrow(/already includes effort "high"/)
    await expect(
      agy.prepare({ launch: { model: 'gemini-4-neon-high', options: { effort: 'medium' } } })
    ).rejects.toThrow(/already includes effort "high"/)

    const cursorBot = makeTestBot({
      id: 'b2',
      agent: 'cursor',
      launch: { model: 'gpt-5', options: { effort: 'low' } }
    })
    const cursor = makeHarness({ bot: cursorBot, catalogs: { cursor: liveCatalog(CURSOR_MODELS) } })
    expect(
      (await cursor.prepare({ setupEdit: { model: 'gpt-5-high' } })).resolve(cursorBot)
    ).toEqual({ launch: { model: 'gpt-5-high' } })
    await expect(
      cursor.prepare({ setupEdit: { model: 'gpt-5-high', effort: 'low' } })
    ).rejects.toThrow(/already includes effort "high"/)
    await expect(
      cursor.prepare({ launch: { model: 'gpt-5-high', options: { effort: 'medium' } } })
    ).rejects.toThrow(/already includes effort "high"/)
  })

  it('fails closed on listing errors while agent-only switch and default reset work offline', async () => {
    const bot = makeTestBot({
      id: 'b1',
      agent: 'claude',
      launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } }
    })
    const { prepare, readCatalog } = makeHarness({
      bot,
      catalogs: { claude: { origin: 'unknown', waitExpired: true } },
      choices: makeChoices(['claude', 'codex'])
    })
    await expect(prepare({ setupEdit: { model: 'claude-opus-4-6' } })).rejects.toThrow(
      /Timed out waiting for claude/
    )
    readCatalog.mockClear()
    expect((await prepare({ setupEdit: { agent: 'codex' } })).resolve(bot)).toEqual({
      agent: 'codex',
      launch: null
    })
    expect((await prepare({ setupEdit: { model: null } })).resolve(bot)).toEqual({ launch: null })
    expect(readCatalog).not.toHaveBeenCalled()
  })

  it('uses static seed catalogs for gemini/codebuddy and uncatalogued restingOptions validation for cline', async () => {
    const geminiBot = makeTestBot({ id: 'b-gem', agent: 'gemini' })
    const gemini = makeHarness({ bot: geminiBot })
    expect(
      (await gemini.prepare({ setupEdit: { model: 'gemini-2.5-pro' } })).resolve(geminiBot)
    ).toEqual({ launch: { model: 'gemini-2.5-pro' } })
    await expect(gemini.prepare({ setupEdit: { model: 'not-a-gemini-model' } })).rejects.toThrow(
      /not available for gemini/
    )
    await expect(
      gemini.prepare({ setupEdit: { model: 'gemini-2.5-pro', effort: 'high' } })
    ).rejects.toThrow(/does not support option "effort"/)

    const codebuddyBot = makeTestBot({ id: 'b-cb', agent: 'codebuddy' })
    const codebuddy = makeHarness({ bot: codebuddyBot })
    expect(
      (await codebuddy.prepare({ setupEdit: { model: 'primary-model', effort: 'high' } })).resolve(
        codebuddyBot
      )
    ).toEqual({ launch: { model: 'primary-model', options: { effort: 'high' } } })
    await expect(
      codebuddy.prepare({ setupEdit: { model: 'primary-model', effort: 'bogus' } })
    ).rejects.toThrow(/Supported values:/)

    const clineBot = makeTestBot({ id: 'b-cline', agent: 'cline' })
    const cline = makeHarness({ bot: clineBot })
    expect(
      (await cline.prepare({ setupEdit: { model: 'custom/cline-model', effort: 'high' } })).resolve(
        clineBot
      )
    ).toEqual({ launch: { model: 'custom/cline-model', options: { effort: 'high' } } })
    await expect(
      cline.prepare({ launch: { model: 'custom/cline-model', options: { fastMode: 'true' } } })
    ).rejects.toThrow(/does not support option "fastMode"/)
    await expect(cline.prepare({ launch: { model: 'default' } })).rejects.toThrow(/--model default/)
  })

  it('refuses cleanly on concurrent agent drift or launch drift when no catalog was loaded', async () => {
    const bot = makeTestBot({ id: 'b1', agent: 'claude', launch: { model: 'claude-sonnet-4-6' } })
    const { prepare, readCatalog } = makeHarness({
      bot,
      catalogs: { claude: liveCatalog(CLAUDE_MODELS) }
    })
    const prepared = await prepare({ setupEdit: { model: 'claude-opus-4-6' } })
    expect(() => prepared.resolve({ ...bot, agent: 'codex' })).toThrow(/changed concurrently/)

    readCatalog.mockClear()
    const noop = await prepare({ setupEdit: { model: 'claude-sonnet-4-6' } })
    expect(readCatalog).not.toHaveBeenCalled()
    expect(() => noop.resolve({ ...bot, launch: { model: 'claude-opus-4-6' } })).toThrow(
      /launch settings changed concurrently/
    )
  })
})
