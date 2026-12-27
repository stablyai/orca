import { describe, expect, it } from 'vitest'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../../mimo/mimo-acp-launch-spec'
import { structuredAgentSessionCurrentOptions } from '../../native-chat/agent-session-wire/options/structured-agent-session-current-options'
import {
  IN_PROCESS_OPTIONS_READER,
  readStructuredAgentSessionOptionsAtRest
} from '../../native-chat/agent-session-wire/options/structured-agent-session-resting-options'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { restoreReplacementModel } from '../options/acp-new-session-model'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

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

function select(
  id: string,
  category: string,
  currentValue: string,
  values: readonly string[]
): SessionConfigOption {
  return {
    id,
    name: id,
    category,
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  }
}

type ScriptedServer = {
  config: () => SessionConfigOption[]
  set: (configId: string, value: string) => void
}

/** OpenCode, OpenCode 2 and Kilo: an `effort` option for a running model that has variants. */
function effortServer(): ScriptedServer {
  const variants: Record<string, string[]> = {
    'anthropic/claude-sonnet-4-5': ['low', 'default'],
    'openai/gpt-5.3-codex': ['low', 'high', 'default'],
    'openai/no-variants': []
  }
  let model = 'anthropic/claude-sonnet-4-5'
  let effort = 'default'
  return {
    config: () => [
      select('model', 'model', model, Object.keys(variants)),
      ...(variants[model].length > 0
        ? [select('effort', 'thought_level', effort, variants[model])]
        : [])
    ],
    set: (configId, value) => {
      if (configId === 'model') {
        model = value
        effort = 'default'
      } else {
        effort = value
      }
    }
  }
}

/** MiMo: each variant is a model row of its own, with no effort option. */
function variantRowServer(): ScriptedServer {
  let model = 'anthropic/claude-sonnet-4-5'
  return {
    config: () => [
      select('model', 'model', model, [
        'anthropic/claude-sonnet-4-5',
        'openai/gpt-5.3-codex',
        'openai/gpt-5.3-codex/low',
        'openai/gpt-5.3-codex/high'
      ])
    ],
    set: (_configId, value) => {
      model = value
    }
  }
}

async function runRestore(spec: AcpLaunchSpec, server: ScriptedServer, savedModel: string) {
  const writes: [string, string][] = []
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: server.config() }, 'new')
  const rawConnection = {
    exited: false,
    closed: false,
    setConfigOption: async (configId: string, value: string) => {
      writes.push([configId, value])
      server.set(configId, value)
      return { configOptions: server.config() }
    },
    setModel: async () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for replacement model writes.
  const connection = rawConnection as unknown as AcpStructuredConnection
  const rawLaunch = { spec, intendedOptions: { model: savedModel } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel reads only spec, intendedOptions, and resume.
  const launch = rawLaunch as unknown as AcpStructuredLaunch
  const restored = await restoreReplacementModel(
    { launch, connection, options, deps: {}, signal: new AbortController().signal },
    { record: () => undefined },
    (key, value) =>
      applyAcpSessionOption(
        { spec, connection, options },
        { key, value },
        { agent: spec.agent, timeoutMs: 5_000 }
      )
  )
  return { restored, writes }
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

  it.each(AGENT_SPECS)(
    'restores a saved model#variant on a replacement session only with its variant for %s',
    async (_agent, spec) => {
      expect(await runRestore(spec, effortServer(), 'openai/gpt-5.3-codex#high')).toEqual({
        restored: 'openai/gpt-5.3-codex',
        writes: [
          ['model', 'openai/gpt-5.3-codex'],
          ['effort', 'high']
        ]
      })
      for (const refused of ['openai/gpt-5.3-codex#bogus', 'openai/no-variants#high']) {
        await expect(runRestore(spec, effortServer(), refused)).rejects.toBeInstanceOf(
          AgentSessionStartFailure
        )
      }
    }
  )

  it('restores a saved MiMo model#variant as its own model row and refuses one it does not list', async () => {
    expect(
      await runRestore(MIMO_LAUNCH_SPEC, variantRowServer(), 'openai/gpt-5.3-codex#high')
    ).toEqual({
      restored: 'openai/gpt-5.3-codex/high',
      writes: [['model', 'openai/gpt-5.3-codex/high']]
    })
    for (const refused of ['openai/gpt-5.3-codex#bogus', 'anthropic/claude-sonnet-4-5#high']) {
      await expect(
        runRestore(MIMO_LAUNCH_SPEC, variantRowServer(), refused)
      ).rejects.toBeInstanceOf(AgentSessionStartFailure)
    }
  })
})
