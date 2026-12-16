import { describe, expect, it, vi } from 'vitest'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import type { HostBotAgentChoices } from '../runtime/rpc/methods/bots-agent-choices'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { prepareBotAgentSetupUpdate } from './bot-agent-setup-validation'
import { makeTestBot } from './bot.test-fixture'

const CLAUDE_MODELS: AgentSessionModelOption[] = [
  {
    id: 'claude-sonnet-4-6',
    label: 'Sonnet 4.6',
    isDefault: true,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
    supportsFastMode: false
  },
  {
    id: 'opus',
    resolvedModel: 'claude-opus-4-6',
    label: 'Opus 4.6',
    isDefault: false,
    efforts: [
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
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
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ]
  }
]

function liveCatalog(models: AgentSessionModelOption[]): AgentSessionModelCatalogResult {
  return { origin: 'probe', fetchedAt: 1, models, fastModeSupport: { supported: true } }
}

function makeChoices(
  runnable: readonly BotAgent[],
  unavailable: HostBotAgentChoices['unavailable'] = {}
): HostBotAgentChoices {
  return {
    agents: [...runnable],
    defaultAgent: runnable[0],
    newChatAgents: runnable.map((agent) => ({ agent })),
    unavailable
  }
}

function makeHarness(args: {
  bot: Bot
  catalogs?: Partial<Record<string, AgentSessionModelCatalogResult>>
  choices?: HostBotAgentChoices
}) {
  const readCatalog = vi.fn(
    async ({ agent }: { agent: string }): Promise<AgentSessionModelCatalogResult> =>
      args.catalogs?.[agent] ?? { origin: 'unknown' }
  )
  const readChoices = vi.fn(
    async (): Promise<HostBotAgentChoices> =>
      args.choices ?? makeChoices(['claude', 'codex', 'antigravity'])
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime subset exercised by prepareBotAgentSetupUpdate.
  const runtime = {
    bots: { list: () => [args.bot] },
    structuredAgentModelCatalog: async () => ({ read: readCatalog }),
    requireStore: () => ({ getSettings: () => ({}) })
  } as unknown as OrcaRuntimeService
  const prepare = (updates: BotUpdateParams['updates']) =>
    prepareBotAgentSetupUpdate(runtime, args.bot.id, updates, {
      agentChoices: readChoices,
      homeFolder: (b) => `/bots/${b.folder}`
    })
  return { prepare, readCatalog, readChoices }
}

describe('bot-agent-setup-validation', () => {
  it('rejects cross-agent models with actionable hints and lists valid IDs', async () => {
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

  it('accepts Claude aliases and resolvedModel IDs, and rejects unsupported effort', async () => {
    const bot = makeTestBot({ id: 'b1', agent: 'claude' })
    const { prepare } = makeHarness({ bot, catalogs: { claude: liveCatalog(CLAUDE_MODELS) } })

    const byAlias = await prepare({ setupEdit: { model: 'opus', effort: 'high' } })
    expect(byAlias.resolve(bot)).toEqual({
      launch: { model: 'opus', options: { effort: 'high' } }
    })

    const byResolved = await prepare({ setupEdit: { model: 'claude-opus-4-6', effort: 'medium' } })
    expect(byResolved.resolve(bot)).toEqual({
      launch: { model: 'claude-opus-4-6', options: { effort: 'medium' } }
    })

    await expect(
      prepare({ setupEdit: { model: 'claude-haiku-4-5', effort: 'high' } })
    ).rejects.toThrow(/does not support reasoning effort/)
    await expect(prepare({ setupEdit: { model: 'opus', effort: 'low' } })).rejects.toThrow(
      /Supported efforts: medium, high/
    )
  })

  it('accepts Antigravity family+effort and leveled IDs, drops inherited effort, and rejects conflicting effort', async () => {
    const bot = makeTestBot({
      id: 'b1',
      agent: 'antigravity',
      launch: { model: 'gemini-4-neon', options: { effort: 'low' } }
    })
    const { prepare } = makeHarness({
      bot,
      catalogs: { antigravity: liveCatalog(AGY_MODELS) }
    })

    const family = await prepare({ setupEdit: { model: 'gemini-4-neon', effort: 'high' } })
    expect(family.resolve(bot)).toEqual({
      launch: { model: 'gemini-4-neon', options: { effort: 'high' } }
    })

    const leveled = await prepare({ setupEdit: { model: 'gemini-4-neon-high' } })
    expect(leveled.resolve(bot)).toEqual({
      launch: { model: 'gemini-4-neon-high' }
    })

    await expect(
      prepare({ setupEdit: { model: 'gemini-4-neon-high', effort: 'low' } })
    ).rejects.toThrow(/already includes effort "high"/)
    await expect(
      prepare({ launch: { model: 'gemini-4-neon-high', options: { effort: 'low' } } })
    ).rejects.toThrow(/already includes effort "high"/)
  })

  it('fails closed when a catalog-capable agent listing fails, while agent-only switch and default reset work offline', async () => {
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
    const switchOnly = await prepare({ setupEdit: { agent: 'codex' } })
    expect(switchOnly.resolve(bot)).toEqual({ agent: 'codex', launch: null })
    expect(readCatalog).not.toHaveBeenCalled()

    const resetOnly = await prepare({ setupEdit: { model: null } })
    expect(resetOnly.resolve(bot)).toEqual({ launch: null })
    expect(readCatalog).not.toHaveBeenCalled()
  })

  it('uses static seed catalogs for gemini/codebuddy and uncatalogued restingOptions validation for cline/droid', async () => {
    const geminiBot = makeTestBot({ id: 'b-gem', agent: 'gemini' })
    const gemini = makeHarness({ bot: geminiBot })
    expect(
      (await gemini.prepare({ setupEdit: { model: 'gemini-2.5-pro' } })).resolve(geminiBot)
    ).toEqual({
      launch: { model: 'gemini-2.5-pro' }
    })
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

  it('refuses cleanly without mutating when the bot agent drifts concurrently between probe and commit', async () => {
    const bot = makeTestBot({ id: 'b1', agent: 'claude' })
    const { prepare } = makeHarness({ bot, catalogs: { claude: liveCatalog(CLAUDE_MODELS) } })

    const prepared = await prepare({ setupEdit: { model: 'claude-sonnet-4-6' } })
    const drifted: Bot = { ...bot, agent: 'codex' }
    expect(() => prepared.resolve(drifted)).toThrow(/changed concurrently/)
  })
})
