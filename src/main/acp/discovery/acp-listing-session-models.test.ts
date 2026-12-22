import { describe, expect, it, vi } from 'vitest'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import type { InitializeResponse, SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { AcpSessionModelDiscovery } from './acp-model-discovery-policy'
import {
  readSessionModels,
  type AcpModelCatalogSessionConnection
} from './acp-listing-session-models'

const FIVE_EFFORTS = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'XHigh' },
  { value: 'max', name: 'Max' }
] as const

const DEVIN_MODELS = [
  { value: 'swe-2-1-medium', name: 'SWE-2.1' },
  { value: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5' },
  { value: 'kimi-k2-6', name: 'Kimi K2.6' }
]

const LISTING: AcpSessionModelDiscovery = {
  kind: 'session',
  listingNamesConfiguredModel: false
}

const DELETABLE_INITIALIZE: InitializeResponse = {
  protocolVersion: 1,
  agentCapabilities: { sessionCapabilities: { delete: {} } }
}

function devinConfigOptions(model: string): SessionConfigOption[] {
  const modelOption: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: DEVIN_MODELS.map((option) => ({ ...option }))
  }
  if (model === 'kimi-k2-6') {
    return [modelOption]
  }
  return [
    modelOption,
    {
      id: 'thought_level',
      name: 'Thought level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: FIVE_EFFORTS.map((option) => ({ ...option }))
    }
  ]
}

function runningModelEffortOptions(
  models: readonly string[],
  effortOption: { id: string; values: readonly string[] }
): (model: string) => SessionConfigOption[] {
  return (model) => [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: models.map((value) => ({ value, name: value }))
    },
    {
      id: effortOption.id,
      name: effortOption.id,
      category: 'thought_level',
      type: 'select',
      currentValue: effortOption.values[0],
      options: effortOption.values.map((value) => ({ value, name: value }))
    }
  ]
}

function createListingConnection(
  configOptions: (model: string) => SessionConfigOption[],
  initialModel: string,
  initialized: InitializeResponse = DELETABLE_INITIALIZE
) {
  const setConfigOption = vi.fn(async (configId: string, value: string) => {
    expect(configId).toBe('model')
    return { configOptions: configOptions(value) }
  })
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => initialized,
    start: async () => ({
      kind: 'new' as const,
      sessionId: 'list-1',
      response: { sessionId: 'list-1', configOptions: configOptions(initialModel) }
    }),
    setConfigOption,
    deleteSession: async () => ({}),
    close: async () => undefined
  }
  return { connection, setConfigOption }
}

describe('readSessionModels on-demand effort probing', () => {
  it('probes only demanded Devin models', async () => {
    const initial = createListingConnection(devinConfigOptions, 'swe-2-1-medium')
    const listed = await readSessionModels(DEVIN_LAUNCH_SPEC, LISTING, initial.connection, '/repo')
    expect(initial.setConfigOption).not.toHaveBeenCalled()
    expect(listed.attemptedModels).toEqual([])
    expect(listed.models.find((model) => model.id === 'kimi-k2-6')?.effortsKnown).toBe(false)

    const thinking = createListingConnection(devinConfigOptions, 'swe-2-1-medium')
    const probedThinking = await readSessionModels(
      DEVIN_LAUNCH_SPEC,
      LISTING,
      thinking.connection,
      '/repo',
      undefined,
      ['claude-opus-5-5-medium']
    )
    expect(thinking.setConfigOption).toHaveBeenCalledTimes(1)
    expect(probedThinking.attemptedModels).toEqual(['claude-opus-5-5-medium'])
    expect(
      probedThinking.models
        .find((model) => model.id === 'claude-opus-5-5-medium')
        ?.efforts.map((choice) => choice.value)
    ).toEqual(FIVE_EFFORTS.map((effort) => effort.value))

    const nonThinking = createListingConnection(devinConfigOptions, 'swe-2-1-medium')
    const probedNonThinking = await readSessionModels(
      DEVIN_LAUNCH_SPEC,
      LISTING,
      nonThinking.connection,
      '/repo',
      undefined,
      ['kimi-k2-6']
    )
    const kimi = probedNonThinking.models.find((model) => model.id === 'kimi-k2-6')
    expect(kimi?.efforts).toEqual([])
    expect(kimi?.effortsKnown).toBeUndefined()
  })

  // These agents report a thought_level option only for the session's running model.
  it.each([
    {
      spec: HERMES_LAUNCH_SPEC,
      models: ['claude-sonnet-5.5', 'claude-haiku-5.5'],
      effortOption: {
        id: 'reasoning_effort',
        values: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
      },
      initialized: { protocolVersion: 1, agentCapabilities: {} }
    },
    {
      spec: KIMI_LAUNCH_SPEC,
      models: ['kimi-code/k3.1-pro-highspeed', 'kimi-code/k3.1-pro'],
      effortOption: { id: 'thinking', values: ['low', 'high', 'max'] },
      initialized: DELETABLE_INITIALIZE
    },
    {
      // Copilot cannot delete sessions; its listing discards the session folder instead.
      spec: COPILOT_LAUNCH_SPEC,
      models: ['claude-sonnet-5.5', 'claude-fable-5.2'],
      effortOption: { id: 'reasoning_effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] },
      initialized: { protocolVersion: 1, agentCapabilities: {} }
    }
  ])(
    'probes only demanded $spec.agent models',
    async ({ spec, models, effortOption, initialized }) => {
      const listing = spec.modelDiscovery
      if (listing.kind !== 'session') {
        throw new Error(`${spec.agent} lists models through a session`)
      }
      const [running, other] = models
      const { connection, setConfigOption } = createListingConnection(
        runningModelEffortOptions(models, effortOption),
        running,
        initialized
      )
      const listed = await readSessionModels(spec, listing, connection, '/repo')
      expect(setConfigOption).not.toHaveBeenCalled()
      expect(listed.models.find((model) => model.id === other)?.effortsKnown).toBe(false)

      const probed = await readSessionModels(spec, listing, connection, '/repo', undefined, [other])
      expect(setConfigOption).toHaveBeenCalledWith('model', other)
      expect(
        probed.models.find((model) => model.id === other)?.efforts.map((choice) => choice.value)
      ).toEqual(effortOption.values)
    }
  )
})

describe('readSessionModels configured default reporting', () => {
  function hermesConnection(): AcpModelCatalogSessionConnection {
    return {
      initialize: async () => DELETABLE_INITIALIZE,
      start: async () => ({
        kind: 'new' as const,
        sessionId: 'hermes-list-1',
        response: {
          sessionId: 'hermes-list-1',
          models: {
            currentModelId: 'hermes-beta',
            availableModels: [
              { modelId: 'hermes-alpha', name: 'Hermes Alpha' },
              { modelId: 'hermes-beta', name: 'Hermes Beta' }
            ]
          }
        }
      }),
      setConfigOption: vi.fn(async () => ({ configOptions: [] })),
      deleteSession: async () => ({}),
      close: async () => undefined
    }
  }

  it('records the model a Hermes listing session opened on as configured', async () => {
    const listing = HERMES_LAUNCH_SPEC.modelDiscovery
    if (listing.kind !== 'session') {
      throw new Error('Hermes lists models through a session')
    }
    const listed = await readSessionModels(HERMES_LAUNCH_SPEC, listing, hermesConnection(), '/repo')
    expect(listed.configured).toEqual({ model: 'hermes-beta' })
  })

  it('does not populate configured when the listing does not name the configured model', async () => {
    const listed = await readSessionModels(HERMES_LAUNCH_SPEC, LISTING, hermesConnection(), '/repo')
    expect(listed.configured).toBeUndefined()
  })

  it('reports the OMP default only when the listing session did not launch on a picked model', async () => {
    const spec = acpLaunchSpecFor('omp')
    if (!spec || spec.modelDiscovery.kind !== 'session') {
      throw new Error('OMP lists models through a session')
    }
    const listing = spec.modelDiscovery
    const defaultSession = createListingConnection(devinConfigOptions, 'swe-2-1-medium')
    const listed = await readSessionModels(spec, listing, defaultSession.connection, '/repo')
    expect(listed.configured).toEqual({ model: 'swe-2-1-medium', effort: 'medium' })

    const pickedModelSession = createListingConnection(devinConfigOptions, 'claude-opus-5-5-medium')
    const launched = await readSessionModels(
      spec,
      listing,
      pickedModelSession.connection,
      '/repo',
      undefined,
      [],
      'claude-opus-5-5-medium'
    )
    expect(launched.configured).toBeUndefined()
  })
})
