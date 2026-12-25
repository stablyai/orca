import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot, BotAgent } from '../../../shared/bot-types'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { BotUpdate, type BotUpdateParams } from '../../../shared/rpc-contract/bots-params'
import * as botAgentChoicesModule from '../../runtime/rpc/methods/bots-agent-choices'
import type { HostBotAgentChoices } from '../../runtime/rpc/methods/bots-agent-choices'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../runtime/rpc/callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import * as botHomeModule from '../bot-home'
import { prepareBotAgentSetupUpdate } from './bot-agent-setup-validation'
import { codeBuddyLegacyModels } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy'
import { makeTestBot } from '../bot.test-fixture'

const efforts = (...values: string[]) => values.map((value) => ({ value, label: value }))
const LMH = efforts('low', 'medium', 'high')
const row = (
  id: string,
  label: string,
  extra?: Partial<AgentSessionModelOption>
): AgentSessionModelOption => ({ id, label, isDefault: false, efforts: [], ...extra })

const CLAUDE_MODELS = [
  row('claude-sonnet-4-6', 'Sonnet 4.6', {
    isDefault: true,
    efforts: LMH,
    supportsFastMode: false
  }),
  row('opus', 'Opus 4.6', {
    resolvedModel: 'claude-opus-4-6',
    efforts: efforts('medium', 'high'),
    supportsFastMode: true
  }),
  row('claude-haiku-4-5', 'Haiku 4.5', { supportsFastMode: false })
]
const AGY_MODELS = [row('gemini-4-neon', 'Gemini 4 Neon', { isDefault: true, efforts: LMH })]
const CURSOR_MODELS = [
  row('gpt-5', 'GPT-5', { isDefault: true, efforts: LMH, supportsFastMode: true }),
  row('claude-opus-4-6', 'Claude Opus 4.6')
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

const botOf = (agent: BotAgent, launch?: Bot['launch']) =>
  makeTestBot({ id: `b-${agent}`, agent, ...(launch ? { launch } : {}) })

function makeHarness(args: {
  bot: Bot
  catalogs?: Partial<Record<string, AgentSessionModelCatalogResult>>
  readCatalog?: (p: { agent: string; selectedModel?: string }) => AgentSessionModelCatalogResult
  choices?: HostBotAgentChoices
  settings?: Record<string, unknown>
}) {
  const readCatalog = vi.fn(
    async (p: { agent: string; selectedModel?: string }): Promise<AgentSessionModelCatalogResult> =>
      args.readCatalog ? args.readCatalog(p) : (args.catalogs?.[p.agent] ?? { origin: 'unknown' })
  )
  vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue(
    args.choices ?? makeChoices(['claude', 'codex', 'antigravity', 'cursor', 'pi'])
  )
  vi.spyOn(botHomeModule, 'botHomeFolder').mockImplementation((b) => `/bots/${b.folder}`)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime subset exercised by prepareBotAgentSetupUpdate.
  const runtime = {
    bots: { list: () => [args.bot] },
    structuredAgentModelCatalog: async () => ({ read: readCatalog }),
    requireStore: () => ({ getSettings: () => args.settings ?? {} })
  } as unknown as OrcaRuntimeService
  const prepare = (
    updates: BotUpdateParams['updates'],
    caller: RpcCallerIdentity = LOCAL_CLI_RPC_CALLER
  ) => prepareBotAgentSetupUpdate(runtime, args.bot.id, updates, caller)
  const run = (updates: BotUpdateParams['updates'], caller?: RpcCallerIdentity) =>
    prepare(updates, caller).then((p) => p.resolve(args.bot))
  const ok = (updates: BotUpdateParams['updates'], expected: unknown, caller?: RpcCallerIdentity) =>
    expect(run(updates, caller)).resolves.toEqual(expected)
  const fail = (updates: BotUpdateParams['updates'], re: RegExp, caller?: RpcCallerIdentity) =>
    expect(prepare(updates, caller)).rejects.toThrow(re)
  return { prepare, run, ok, fail, readCatalog }
}

afterEach(() => vi.restoreAllMocks())

describe('bot-agent-setup-validation', () => {
  it('enforces the setupEdit wire contract on BotUpdate', () => {
    const ok = (updates: unknown) => BotUpdate.safeParse({ botId: 'b1', updates }).success
    expect(ok({ setupEdit: {} })).toBe(false)
    expect(ok({ setupEdit: { agent: 'codex' }, agent: 'codex' })).toBe(false)
    expect(ok({ setupEdit: { model: 'opus' }, launch: { model: 'opus' } })).toBe(false)
  })

  it('rejects cross-agent models, literal default, nested options.model, and bare Pi models on host', async () => {
    const { fail } = makeHarness({
      bot: makeTestBot({ id: 'b1', agent: 'claude' }),
      catalogs: { claude: liveCatalog(CLAUDE_MODELS) }
    })
    await fail(
      { setupEdit: { model: 'gemini-4-neon-high' } },
      /not available for claude.*orca agent models --agent claude/
    )
    await fail({ setupEdit: { model: 'Sonnet 4.6' } }, /Did you mean "claude-sonnet-4-6"/)
    await fail({ launch: { model: 'default' } }, /--model default/)
    await fail(
      { launch: { model: 'claude-sonnet-4-6', options: { model: 'evil' } } },
      /nested "model"/
    )

    const pi = makeHarness({ bot: makeTestBot({ id: 'b-pi', agent: 'pi' }) })
    await pi.fail({ setupEdit: { model: 'bare-model' } }, /provider\/id/)
    await pi.fail({ launch: { model: 'bare-model' } }, /provider\/id/)
  })

  it('rejects unavailable agents on switch with reason and available host agents', async () => {
    const { fail, readCatalog } = makeHarness({
      bot: makeTestBot({ id: 'b1', agent: 'claude' }),
      choices: makeChoices(['claude', 'codex'], {
        antigravity: 'not-installed',
        gemini: 'off',
        opencode: 'too-old'
      })
    })
    await fail(
      { setupEdit: { agent: 'antigravity' } },
      /antigravity.*not installed.*Available agents on this host: claude, codex/
    )
    await fail({ setupEdit: { agent: 'gemini' } }, /turned off/)
    await fail({ setupEdit: { agent: 'opencode' } }, /too old/)
    expect(readCatalog).not.toHaveBeenCalled()
  })

  it('accepts Claude aliases/resolvedModel, reconciles carried options on raw launch switches, and rejects explicit invalid effort', async () => {
    const opts = { effort: 'high', fastMode: 'true' }
    const { ok, fail } = makeHarness({
      bot: botOf('claude', { model: 'claude-opus-4-6', options: opts }),
      catalogs: { claude: liveCatalog(CLAUDE_MODELS) }
    })
    await ok(
      { setupEdit: { model: 'opus', effort: 'high' } },
      { launch: { model: 'opus', options: opts } }
    )
    await ok(
      { setupEdit: { model: 'claude-opus-4-6', effort: 'medium' } },
      { launch: { model: 'claude-opus-4-6', options: { effort: 'medium', fastMode: 'true' } } }
    )
    await ok(
      { launch: { model: 'claude-haiku-4-5', options: opts } },
      { launch: { model: 'claude-haiku-4-5' } }
    )
    await ok(
      { launch: { model: 'claude-sonnet-4-6', options: opts } },
      { launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } } }
    )
    await fail(
      { launch: { model: 'claude-sonnet-4-6', options: { effort: 'xhigh' } } },
      /Supported efforts: low, medium, high/
    )
    await fail(
      { setupEdit: { model: 'claude-haiku-4-5', effort: 'high' } },
      /does not support reasoning effort/
    )
    await fail({ setupEdit: { model: 'opus', effort: 'low' } }, /Supported efforts: medium, high/)
  })

  it('handles Antigravity and Cursor leveled IDs, drops inherited effort, and rejects conflicting effort', async () => {
    const re = /already includes effort "high"/
    for (const [agent, base, leveled, models] of [
      ['antigravity', 'gemini-4-neon', 'gemini-4-neon-high', AGY_MODELS],
      ['cursor', 'gpt-5', 'gpt-5-high', CURSOR_MODELS]
    ] as const) {
      const h = makeHarness({
        bot: botOf(agent, { model: base, options: { effort: 'low' } }),
        catalogs: { [agent]: liveCatalog(models) }
      })
      await h.ok(
        { setupEdit: { model: base, effort: 'high' } },
        { launch: { model: base, options: { effort: 'high' } } }
      )
      await h.ok({ setupEdit: { model: leveled } }, { launch: { model: leveled } })
      await h.fail({ setupEdit: { model: leveled, effort: 'low' } }, re)
      await h.fail({ launch: { model: leveled, options: { effort: 'medium' } } }, re)
    }
    const cur = makeHarness({
      bot: botOf('cursor'),
      catalogs: { cursor: liveCatalog(CURSOR_MODELS) }
    })
    await cur.ok({ setupEdit: { model: 'gpt-5-fast' } }, { launch: { model: 'gpt-5-fast' } })
    await cur.fail({ setupEdit: { model: 'claude-opus-4-6-high' } }, /reasoning effort/)
    await cur.fail({ setupEdit: { model: 'claude-opus-4-6-fast' } }, /does not support fastMode/)
  })

  it('fails closed on listing errors while agent-only switch and default reset work offline', async () => {
    const { run, fail, readCatalog } = makeHarness({
      bot: botOf('claude', { model: 'claude-sonnet-4-6', options: { effort: 'high' } }),
      catalogs: { claude: { origin: 'unknown', waitExpired: true } },
      choices: makeChoices(['claude', 'codex'])
    })
    await fail({ setupEdit: { model: 'claude-opus-4-6' } }, /Timed out waiting for claude/)
    readCatalog.mockClear()
    expect(await run({ setupEdit: { agent: 'codex' } })).toEqual({ agent: 'codex', launch: null })
    expect(await run({ setupEdit: { model: null } })).toEqual({ launch: null })
    expect(readCatalog).not.toHaveBeenCalled()
  })

  it('only accepts CodeBuddy aliases offered by the host and never guesses them from a failed read', async () => {
    const legacy = makeHarness({
      bot: botOf('codebuddy'),
      catalogs: {
        codebuddy: { origin: 'compatibility', fetchedAt: 1, models: codeBuddyLegacyModels() }
      }
    })
    const options = { effort: 'high' }
    await legacy.fail({ setupEdit: { model: 'primary-model', ...options } }, /Cannot verify/)
    await legacy.fail(
      { launch: { model: 'primary-model', options } },
      /Cannot verify/,
      DESKTOP_RPC_CALLER
    )
    await legacy.ok({ setupEdit: options }, { launch: { options } })
    const cb = makeHarness({
      bot: botOf('codebuddy'),
      catalogs: { codebuddy: liveCatalog(codeBuddyLegacyModels()) }
    })
    await cb.ok(
      { setupEdit: { model: 'primary-model', effort: 'high' } },
      { launch: { model: 'primary-model', options: { effort: 'high' } } }
    )
    await cb.fail({ setupEdit: { model: 'primary-model', effort: 'bogus' } }, /Supported efforts:/)

    await cb.fail({ setupEdit: { model: 'not-a-codebuddy-model' } }, /not available for codebuddy/)
    for (const [reason, expected] of [
      [{}, /could not load/i],
      [{ unavailable: { reason: 'notSignedIn' } }, /signed out/],
      [{ listingInProgress: true }, /in progress/],
      [{ waitExpired: true }, /Timed out/]
    ] as const) {
      const blocked = makeHarness({
        bot: botOf('codebuddy'),
        catalogs: { codebuddy: { origin: 'unknown', ...reason } }
      })
      await blocked.fail({ setupEdit: { model: 'primary-model' } }, expected)
    }
    const live = makeHarness({
      bot: botOf('codebuddy'),
      catalogs: { codebuddy: liveCatalog([row('listed', 'Listed')]) }
    })
    await live.fail({ setupEdit: { model: 'primary-model' } }, /not available for codebuddy/)
  })

  it('uses the static seed catalog for gemini and uncatalogued restingOptions validation for cline', async () => {
    const g = makeHarness({ bot: botOf('gemini') })
    await g.ok({ setupEdit: { model: 'gemini-2.5-pro' } }, { launch: { model: 'gemini-2.5-pro' } })
    await g.fail({ setupEdit: { model: 'not-a-gemini-model' } }, /not available for gemini/)
    await g.fail({ setupEdit: { model: 'gemini-2.5-pro', effort: 'high' } }, /option "effort"/)

    const cl = makeHarness({ bot: botOf('cline') })
    await cl.ok(
      { setupEdit: { model: 'custom/cline-model', effort: 'high' } },
      { launch: { model: 'custom/cline-model', options: { effort: 'high' } } }
    )
    await cl.fail(
      { launch: { model: 'custom/cline-model', options: { fastMode: 'true' } } },
      /option "fastMode"/
    )
    await cl.fail({ launch: { model: 'default' } }, /--model default/)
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

  it('allows Settings callers to switch to install-first agents while rejecting them from CLI', async () => {
    const unavail = { codex: 'not-installed', antigravity: 'not-installed', gemini: 'off' } as const
    const { run, fail } = makeHarness({
      bot: makeTestBot({ id: 'b1', agent: 'claude' }),
      choices: makeChoices(['claude', 'codex'], unavail)
    })
    const ui = DESKTOP_RPC_CALLER
    const toCodex = { agent: 'codex' as const, launch: null }
    expect(await run(toCodex, ui)).toEqual(toCodex)
    await fail({ agent: 'antigravity' }, /not installed/, ui)
    await fail({ agent: 'gemini' }, /turned off/, ui)
    await fail({ setupEdit: { agent: 'codex' } }, /not installed/)
    await fail(toCodex, /not installed/, LOCAL_CLI_RPC_CALLER)
  })

  it('falls back to shown/built-in/uncatalogued validation for Settings while keeping CLI fail-closed', async () => {
    const ui = DESKTOP_RPC_CALLER
    const listed = [
      row('listed-a', 'Listed A', { efforts: efforts('low', 'high') }),
      row('listed-b', 'Listed B')
    ]
    const signedOut: AgentSessionModelCatalogResult = {
      ...liveCatalog(listed),
      unavailable: { reason: 'notSignedIn' }
    }
    const pickB = { launch: { model: 'listed-b' } }
    const opusFast = { launch: { model: 'opus', options: { fastMode: 'true' } } }
    const keepHigh = { launch: { model: 'listed-a', options: { effort: 'high' } } }

    const claude = makeHarness({
      bot: makeTestBot({ id: 'b1', agent: 'claude', launch: { model: 'listed-a' } }),
      catalogs: { claude: signedOut }
    })
    const claudeErr = (model: string) =>
      claude.prepare({ launch: { model } }, ui).catch((e: Error) => e.message)
    await claude.ok(pickB, pickB, ui)
    await claude.ok(opusFast, opusFast, ui)
    expect(await claudeErr('gemini-4-neon')).toMatch(/not available for claude/)
    expect(await claudeErr('gemini-4-neon')).not.toMatch(/--model|orca agent models/)
    expect(await claudeErr('default')).not.toMatch(/--model default/)
    await claude.fail({ setupEdit: { model: 'listed-b' } }, /signed out/)

    const agyBot = makeTestBot({ id: 'b2', agent: 'antigravity', launch: { model: 'listed-a' } })
    const agySignedOut = makeHarness({ bot: agyBot, catalogs: { antigravity: signedOut } })
    await agySignedOut.ok(pickB, pickB, ui)
    await agySignedOut.ok(keepHigh, keepHigh, ui)
    await agySignedOut.fail({ launch: { model: 'opus' } }, /not available for antigravity/, ui)
    await agySignedOut.fail({ setupEdit: { model: 'listed-b' } }, /signed out/)

    const agyUnknown = makeHarness({
      bot: agyBot,
      catalogs: { antigravity: { origin: 'unknown' } }
    })
    await agyUnknown.ok(pickB, pickB, ui)
    await agyUnknown.fail({ launch: { model: 'default' } }, /Reset the model setting/, ui)
    await agyUnknown.fail({ setupEdit: { model: 'listed-b' } }, /Could not verify models/)

    const fastOnly = { launch: { options: { fastMode: 'true' } } }
    await makeHarness({
      bot: botOf('claude'),
      settings: { agentLaunchChoices: { claude: { model: 'opus' } } }
    }).ok(fastOnly, fastOnly, ui)
  })

  it('passes selectedModel to catalog.read for per-model effort discovery', async () => {
    const id = 'anthropic/claude-x'
    const readCatalog = ({ selectedModel }: { selectedModel?: string }) =>
      liveCatalog([
        row('anthropic/default-a', 'Default A', { isDefault: true, effortsKnown: false }),
        row(id, 'Claude X', {
          efforts: selectedModel === id ? efforts('low', 'high') : [],
          ...(selectedModel === id ? {} : { effortsKnown: false })
        })
      ])
    const explicit = makeHarness({ bot: botOf('opencode'), readCatalog })
    await explicit.ok(
      { setupEdit: { model: id, effort: 'high' } },
      { launch: { model: id, options: { effort: 'high' } } }
    )
    const inherited = makeHarness({
      bot: botOf('opencode2'),
      settings: { agentLaunchChoices: { opencode2: { model: id } } },
      readCatalog
    })
    await inherited.ok(
      { setupEdit: { effort: 'high' } },
      { launch: { options: { effort: 'high' } } }
    )
    for (const h of [explicit, inherited]) {
      expect(h.readCatalog).toHaveBeenCalledWith(expect.objectContaining({ selectedModel: id }))
    }
  })
})

it.each([undefined, 'existing'])(
  'checks effort without a listing while preserving CodeBuddy model %s',
  async (model) => {
    const bot = botOf('codebuddy', model ? { model } : undefined)
    const cb = makeHarness({
      bot,
      settings: { agentLaunchChoices: { codebuddy: { model: 'retired' } } }
    })
    const launch = { ...bot.launch, options: { effort: 'high' } }
    await cb.ok({ setupEdit: { effort: 'high' } }, { launch })
    await cb.ok({ launch }, { launch }, DESKTOP_RPC_CALLER)
    await cb.fail({ setupEdit: { effort: 'bogus' } }, /Supported values/)
    await cb.fail({ setupEdit: { model: 'new', effort: 'high' } }, /could not load/i)
    await cb.fail({ launch: { ...launch, model: 'new' } }, /could not load/i, DESKTOP_RPC_CALLER)
    const prepared = await cb.prepare({ setupEdit: { effort: 'high' } })
    expect(() => prepared.resolve({ ...bot, launch: { model: 'other' } })).toThrow()
  }
)
