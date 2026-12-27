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
  ['kilo', KILO_LAUNCH_SPEC],
  ['mimo-code', MIMO_LAUNCH_SPEC]
] as const

async function readRestingOptions(
  agent: (typeof AGENT_SPECS)[number][0],
  spec: (typeof AGENT_SPECS)[number][1],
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

async function runOpencodeRestore(
  savedModel: string,
  {
    savedEffort,
    startModel = 'anthropic/claude-sonnet-4-5',
    effortMenu = true
  }: { savedEffort?: string; startModel?: string; effortMenu?: boolean } = {},
  writes: [string, string][] = []
) {
  const spec = acpLaunchSpecFor('opencode')!
  let serverModel = startModel
  let serverEffort = 'default'
  const makeConfig = (model: string, effort: string): SessionConfigOption[] => {
    const config: SessionConfigOption[] = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: model,
        options: [
          { value: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
          { value: 'openai/gpt-5.3-codex', name: 'GPT-5.3 Codex' }
        ]
      },
      {
        id: 'thought_level',
        name: 'Reasoning effort',
        category: 'thought_level',
        type: 'select',
        currentValue: effort,
        options:
          model === 'openai/gpt-5.3-codex'
            ? [
                { value: 'default', name: 'Default' },
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' }
              ]
            : [
                { value: 'default', name: 'Default' },
                { value: 'low', name: 'Low' }
              ]
      }
    ]
    return effortMenu ? config : config.filter((option) => option.id !== 'thought_level')
  }
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'new')
  const rawConnection = {
    exited: false,
    closed: false,
    setConfigOption: async (configId: string, value: string) => {
      writes.push([configId, value])
      if (configId === 'model') {
        serverModel = value
        serverEffort = 'default'
      } else if (configId === 'thought_level') {
        serverEffort = value
      }
      return { configOptions: makeConfig(serverModel, serverEffort) }
    },
    setModel: async () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for replacement model writes.
  const connection = rawConnection as unknown as AcpStructuredConnection
  const rawLaunch = {
    spec,
    intendedOptions: { model: savedModel, ...(savedEffort ? { effort: savedEffort } : {}) }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel reads only spec, intendedOptions, and resume.
  const launch = rawLaunch as unknown as AcpStructuredLaunch
  const write = (key: 'model' | 'effort', value: string) =>
    applyAcpSessionOption(
      { spec, connection, options },
      { key, value },
      { agent: 'opencode', timeoutMs: 5_000 }
    )
  const restored = await restoreReplacementModel(
    {
      launch,
      connection,
      options,
      deps: {},
      signal: new AbortController().signal
    },
    { record: () => undefined },
    write
  )
  return { restored, writes, current: options.read().current }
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

  it('restores a saved model#variant on replacement session open and rejects an unsupported variant', async () => {
    const result = await runOpencodeRestore('openai/gpt-5.3-codex#high')
    expect(result.restored).toBe('openai/gpt-5.3-codex')
    expect(result.writes).toEqual([
      ['model', 'openai/gpt-5.3-codex'],
      ['thought_level', 'high']
    ])
    expect(result.current).toMatchObject({ model: 'openai/gpt-5.3-codex', effort: 'high' })

    await expect(runOpencodeRestore('openai/gpt-5.3-codex#bogus')).rejects.toBeInstanceOf(
      AgentSessionStartFailure
    )
  })

  it('lets an explicit saved effort win over the model#variant on replacement restore', async () => {
    const result = await runOpencodeRestore('openai/gpt-5.3-codex#high', { savedEffort: 'low' })
    expect(result.restored).toBe('openai/gpt-5.3-codex')
    expect(result.writes).toEqual([
      ['model', 'openai/gpt-5.3-codex'],
      ['thought_level', 'low']
    ])
    expect(result.current).toMatchObject({ model: 'openai/gpt-5.3-codex', effort: 'low' })
  })

  it('fails closed when the switched model exposes no effort menu for a saved #variant', async () => {
    for (const savedModel of ['openai/gpt-5.3-codex#high', 'openai/gpt-5.3-codex#bogus']) {
      // Target is not current yet, so its listed row is unprobed; the live menu still has to offer it.
      const fromOtherModel: [string, string][] = []
      await expect(
        runOpencodeRestore(savedModel, { effortMenu: false }, fromOtherModel)
      ).rejects.toBeInstanceOf(AgentSessionStartFailure)
      expect(fromOtherModel).toEqual([['model', 'openai/gpt-5.3-codex']])

      // Already on the target: its listed row is probed empty and nothing is written.
      const onTarget: [string, string][] = []
      await expect(
        runOpencodeRestore(
          savedModel,
          { effortMenu: false, startModel: 'openai/gpt-5.3-codex' },
          onTarget
        )
      ).rejects.toBeInstanceOf(AgentSessionStartFailure)
      expect(onTarget).toEqual([])
    }
  })
})
