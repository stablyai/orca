import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../../mimo/mimo-acp-launch-spec'
import { structuredAgentSessionCurrentOptions } from '../../native-chat/agent-session-wire/options/structured-agent-session-current-options'
import {
  IN_PROCESS_OPTIONS_READER,
  readStructuredAgentSessionOptionsAtRest
} from '../../native-chat/agent-session-wire/options/structured-agent-session-resting-options'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { readSessionModels } from '../discovery/acp-listing-session-models'
import type { AcpSessionEvent } from '../protocol/acp-session-events'

const OPENCODE_LISTED_MODELS: AgentSessionModelOption[] = [
  {
    id: 'anthropic/claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    isDefault: true,
    efforts: [
      { value: 'default', label: 'Default' },
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  },
  {
    id: 'openai/gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    isDefault: false,
    efforts: [
      { value: 'default', label: 'Default' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' }
    ]
  },
  {
    id: 'openai/gpt-5.3-codex-unprobed',
    label: 'GPT-5.3 Codex (Unprobed)',
    isDefault: false,
    efforts: [],
    effortsKnown: false
  },
  {
    id: 'openai/gpt-5.3-codex-no-effort',
    label: 'GPT-5.3 Codex (No effort)',
    isDefault: false,
    efforts: []
  },
  {
    id: 'custom/model#v1',
    label: 'Custom Model #v1',
    isDefault: false,
    efforts: []
  }
]

const AGENT_SPECS = [
  ['opencode', acpLaunchSpecFor('opencode')!],
  ['opencode2', acpLaunchSpecFor('opencode2')!],
  ['kilo', KILO_LAUNCH_SPEC]
] as const

it.each([0, 100])(
  'keeps a custom provider when OpenCode replaces its menu %i ms after session/new',
  async (delay) => {
    const menu = (id: string) => [
      {
        id: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: id,
        options: [{ value: id, name: id }]
      }
    ]
    let notify: ((event: AcpSessionEvent) => void) | undefined
    const report = (sessionId: string, id: string) =>
      notify?.({
        kind: 'known',
        notification: {
          sessionId,
          update: { sessionUpdate: 'config_option_update', configOptions: menu(id) }
        }
      })
    vi.useFakeTimers()
    try {
      const result = readSessionModels({
        spec: acpLaunchSpecFor('opencode2')!,
        listing: { kind: 'session', listingNamesConfiguredModel: false },
        workspace: '/work',
        connection: {
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { delete: {} } }
          }),
          subscribe: (listener: (event: AcpSessionEvent) => void) => {
            notify = listener
            return () => {
              notify = undefined
            }
          },
          start: async (_, received) => {
            vi.advanceTimersByTime(5_140)
            const started = {
              kind: 'new' as const,
              sessionId: 'probe',
              response: { sessionId: 'probe', configOptions: menu('opencode/free') }
            }
            received?.(started)
            report('another', 'other/model')
            report('probe', 'opencode/free')
            if (delay === 0) {
              report('probe', 'custom/writer')
            } else {
              setTimeout(() => report('probe', 'custom/writer'), delay)
            }
            return started
          },
          deleteSession: async () => ({}),
          setConfigOption: async () => ({ configOptions: [] }),
          close: async () => true
        }
      })
      await vi.runAllTimersAsync()
      expect((await result).models.map((model) => model.id)).toEqual(['custom/writer'])
    } finally {
      vi.useRealTimers()
    }
  }
)

function openCodeModelMenu(ids: readonly string[]) {
  return [
    {
      id: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue: ids[0] ?? '',
      options: ids.map((id) => ({ value: id, name: id }))
    }
  ]
}

function fakeOpenCodeListingConnection(
  onStart: (
    received:
      | ((session: {
          kind: 'new'
          sessionId: string
          response: { sessionId: string; configOptions: ReturnType<typeof openCodeModelMenu> }
        }) => void)
      | undefined,
    report: (ids: readonly string[]) => void
  ) => ReturnType<typeof openCodeModelMenu>
) {
  let notify: ((event: AcpSessionEvent) => void) | undefined
  const report = (ids: readonly string[]) =>
    notify?.({
      kind: 'known',
      notification: {
        sessionId: 'probe',
        update: { sessionUpdate: 'config_option_update', configOptions: openCodeModelMenu(ids) }
      }
    })
  return {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { delete: {} } }
    }),
    subscribe: (listener: (event: AcpSessionEvent) => void) => {
      notify = listener
      return () => {
        notify = undefined
      }
    },
    start: async (_: unknown, received?: Parameters<typeof onStart>[0]) => {
      const configOptions = onStart(received, report)
      return {
        kind: 'new' as const,
        sessionId: 'probe',
        response: { sessionId: 'probe', configOptions }
      }
    },
    deleteSession: async () => ({}),
    setConfigOption: async () => ({ configOptions: [] }),
    close: async () => true
  }
}

it('settles chained updates, fast same-read updates, and shrink-only removals without delaying complete fast listings', async () => {
  const spec = acpLaunchSpecFor('opencode')!
  const listing = { kind: 'session' as const, listingNamesConfiguredModel: false }
  vi.useFakeTimers()
  try {
    const fastComplete = await readSessionModels({
      spec,
      listing,
      workspace: '/work',
      connection: fakeOpenCodeListingConnection((received) => {
        vi.advanceTimersByTime(400)
        const configOptions = openCodeModelMenu(['builtin/a'])
        received?.({
          kind: 'new',
          sessionId: 'probe',
          response: { sessionId: 'probe', configOptions }
        })
        return configOptions
      })
    })
    expect(fastComplete.models.map((model) => model.id)).toEqual(['builtin/a'])

    const chainedSlow = readSessionModels({
      spec,
      listing,
      workspace: '/work',
      connection: fakeOpenCodeListingConnection((received, report) => {
        vi.advanceTimersByTime(5_140)
        const configOptions = openCodeModelMenu(['builtin/a'])
        received?.({
          kind: 'new',
          sessionId: 'probe',
          response: { sessionId: 'probe', configOptions }
        })
        setTimeout(() => report(['builtin/a', 'nexus-fireworks/b']), 100)
        setTimeout(() => report(['builtin/a', 'nexus-fireworks/b', 'magpie/deepseek']), 300)
        return configOptions
      })
    })
    await vi.runAllTimersAsync()
    expect((await chainedSlow).models.map((model) => model.id)).toEqual([
      'builtin/a',
      'nexus-fireworks/b',
      'magpie/deepseek'
    ])

    const fastSameRead = readSessionModels({
      spec,
      listing,
      workspace: '/work',
      connection: fakeOpenCodeListingConnection((received, report) => {
        vi.advanceTimersByTime(400)
        const configOptions = openCodeModelMenu(['builtin/a'])
        received?.({
          kind: 'new',
          sessionId: 'probe',
          response: { sessionId: 'probe', configOptions }
        })
        report(['builtin/a', 'nexus-fireworks/b'])
        setTimeout(() => report(['builtin/a', 'nexus-fireworks/b', 'magpie/deepseek']), 100)
        return configOptions
      })
    })
    await vi.runAllTimersAsync()
    expect((await fastSameRead).models.map((model) => model.id)).toEqual([
      'builtin/a',
      'nexus-fireworks/b',
      'magpie/deepseek'
    ])

    const shrinkOnly = readSessionModels({
      spec,
      listing,
      workspace: '/work',
      connection: fakeOpenCodeListingConnection((received, report) => {
        vi.advanceTimersByTime(5_140)
        const configOptions = openCodeModelMenu(['opencode/free', 'anthropic/claude'])
        received?.({
          kind: 'new',
          sessionId: 'probe',
          response: { sessionId: 'probe', configOptions }
        })
        setTimeout(() => report(['anthropic/claude']), 100)
        return configOptions
      })
    })
    await vi.runAllTimersAsync()
    expect((await shrinkOnly).models.map((model) => model.id)).toEqual(['anthropic/claude'])

    const baseConnection = fakeOpenCodeListingConnection((received, report) => {
      vi.advanceTimersByTime(4_900)
      const configOptions = openCodeModelMenu(['builtin/a'])
      received?.({
        kind: 'new',
        sessionId: 'probe',
        response: { sessionId: 'probe', configOptions }
      })
      setTimeout(() => report(['builtin/a', 'magpie/deepseek']), 150)
      return configOptions
    })
    const borderlineSlow = readSessionModels({
      spec,
      listing,
      workspace: '/work',
      connection: {
        ...baseConnection,
        initialize: async () => {
          vi.advanceTimersByTime(200)
          return baseConnection.initialize()
        }
      }
    })
    await vi.runAllTimersAsync()
    expect((await borderlineSlow).models.map((model) => model.id)).toEqual([
      'builtin/a',
      'magpie/deepseek'
    ])
  } finally {
    vi.useRealTimers()
  }
})

async function readRestingOptions(
  agent: string,
  spec: AcpLaunchSpec,
  stored: Record<string, string>,
  models: AgentSessionModelOption[] = OPENCODE_LISTED_MODELS
) {
  const definition = acpStructuredAgentDefinition(spec)
  const deps = {
    store: {
      getConversation: () => ({
        sessionId: `${agent}-chat-1`,
        provider: agent,
        options: stored,
        providerHandleChain: []
      })
    },
    agents: {
      definition: (name: string) => (name === agent ? definition : null)
    },
    modelCatalog: {
      read: async () => ({
        origin: 'live' as const,
        models,
        verifiedModelIds: models.map((model) => model.id)
      })
    }
  }
  return readStructuredAgentSessionOptionsAtRest(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for resting options lookup.
    deps as unknown as Parameters<typeof readStructuredAgentSessionOptionsAtRest>[0],
    `${agent}-chat-1`,
    IN_PROCESS_OPTIONS_READER,
    { records: null }
  )
}

describe('OPENCODE_ACP_DIALECT listedSelection', () => {
  it.each(AGENT_SPECS)(
    'resolves saved model#variant onto the listed model and effort at rest and live for %s',
    async (agent, spec) => {
      const resting = await readRestingOptions(agent, spec, {
        model: 'openai/gpt-5.3-codex#high'
      })
      expect(resting.current.model).toBe('openai/gpt-5.3-codex')
      expect(resting.current.effort).toBe('high')
      expect(resting.models.some((model) => model.id === 'openai/gpt-5.3-codex#high')).toBe(false)

      const definition = acpStructuredAgentDefinition(spec)
      const live = structuredAgentSessionCurrentOptions({
        agent,
        restingRules: definition.restingOptions,
        stored: { model: 'openai/gpt-5.3-codex#high' },
        reported: {
          models: OPENCODE_LISTED_MODELS,
          current: {
            model: 'openai/gpt-5.3-codex',
            effort: 'high',
            confirmed: ['model', 'effort']
          }
        },
        selected: resting,
        restingOptions: resting,
        displayDefault: undefined,
        projectCurrent: undefined
      })
      expect(live.current.model).toBe('openai/gpt-5.3-codex')
      expect(live.current.effort).toBe('high')
      expect(live.confirmed).toEqual(['model', 'effort'])
      expect(live.acceptedInputSources).toEqual({ model: 'saved', effort: 'saved' })
    }
  )

  it('resolves model#variant for unprobed listed models and lets an explicit saved effort win', async () => {
    const spec = acpLaunchSpecFor('opencode')!
    const unprobed = await readRestingOptions('opencode', spec, {
      model: 'openai/gpt-5.3-codex-unprobed#high'
    })
    expect(unprobed.current.model).toBe('openai/gpt-5.3-codex-unprobed')
    expect(unprobed.current.effort).toBe('high')
    expect(unprobed.models.some((model) => model.id === 'openai/gpt-5.3-codex-unprobed#high')).toBe(
      false
    )

    const overridden = await readRestingOptions('opencode', spec, {
      model: 'openai/gpt-5.3-codex#high',
      effort: 'low',
      interactionMode: 'plan'
    })
    expect(overridden.current.model).toBe('openai/gpt-5.3-codex')
    expect(overridden.current.effort).toBe('low')

    const definition = acpStructuredAgentDefinition(spec)
    const liveOverridden = structuredAgentSessionCurrentOptions({
      agent: 'opencode',
      restingRules: definition.restingOptions,
      stored: { model: 'openai/gpt-5.3-codex#high', effort: 'low', interactionMode: 'plan' },
      reported: {
        models: OPENCODE_LISTED_MODELS,
        current: {
          model: 'openai/gpt-5.3-codex',
          effort: 'low',
          confirmed: ['model', 'effort']
        }
      },
      selected: overridden,
      restingOptions: overridden,
      displayDefault: undefined,
      projectCurrent: undefined
    })
    expect(liveOverridden.current.interactionMode).toBe('plan')
    expect(liveOverridden.confirmed).toEqual(['model', 'effort'])
  })

  it('leaves listed ids with #, unknown base models, unsupported variants, and malformed # values untouched', async () => {
    const spec = acpLaunchSpecFor('opencode')!

    const literalHash = await readRestingOptions('opencode', spec, { model: 'custom/model#v1' })
    expect(literalHash.current.model).toBe('custom/model#v1')
    expect(literalHash.current.effort).toBeUndefined()

    const retired = await readRestingOptions('opencode', spec, {
      model: 'openai/retired-model#high'
    })
    expect(retired.current.model).toBe('openai/retired-model#high')
    expect(retired.current.effort).toBeUndefined()

    const unsupportedVariant = await readRestingOptions('opencode', spec, {
      model: 'openai/gpt-5.3-codex#bogus'
    })
    expect(unsupportedVariant.current.model).toBe('openai/gpt-5.3-codex#bogus')
    expect(unsupportedVariant.current.effort).toBeUndefined()

    const probedNoEffort = await readRestingOptions('opencode', spec, {
      model: 'openai/gpt-5.3-codex-no-effort#high'
    })
    expect(probedNoEffort.current.model).toBe('openai/gpt-5.3-codex-no-effort#high')
    expect(probedNoEffort.current.effort).toBeUndefined()

    const trailingHash = await readRestingOptions('opencode', spec, {
      model: 'openai/gpt-5.3-codex#'
    })
    expect(trailingHash.current.model).toBe('openai/gpt-5.3-codex#')
    expect(trailingHash.current.effort).toBeUndefined()

    const leadingHash = await readRestingOptions('opencode', spec, { model: '#high' })
    expect(leadingHash.current.model).toBe('#high')
    expect(leadingHash.current.effort).toBeUndefined()
  })

  it('keeps a MiMo variant its listing has no row for unlisted, never as the plain model', async () => {
    const discovery = MIMO_LAUNCH_SPEC.modelDiscovery
    if (discovery?.kind !== 'command') {
      throw new Error('MiMo lists its models with a command')
    }
    const models = discovery.parse(
      'xiaomi/mimo-v2\n{\n  "name": "MiMo V2",\n  "variants": { "high": {} }\n}\n'
    )
    expect(models.map(({ id }) => id)).toEqual(['xiaomi/mimo-v2'])
    const resting = await readRestingOptions(
      'mimo-code',
      MIMO_LAUNCH_SPEC,
      { model: 'xiaomi/mimo-v2#high' },
      models
    )
    expect(resting.current.model).toBe('xiaomi/mimo-v2#high')
    expect(resting.current.effort).toBeUndefined()
  })

  it('shows a MiMo model#variant as the model/variant row its running chat lists', async () => {
    const models = ['xiaomi/mimo-v2', 'xiaomi/mimo-v2/high'].map((id) => ({
      id,
      label: id,
      isDefault: false,
      efforts: []
    }))
    const resting = await readRestingOptions(
      'mimo-code',
      MIMO_LAUNCH_SPEC,
      { model: 'xiaomi/mimo-v2#high' },
      models
    )
    expect(resting.current.model).toBe('xiaomi/mimo-v2/high')
    expect(resting.current.effort).toBeUndefined()
  })
})
