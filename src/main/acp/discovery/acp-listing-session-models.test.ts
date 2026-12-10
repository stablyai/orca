import { describe, expect, it, vi } from 'vitest'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import type { InitializeResponse, SessionConfigOption } from '../generated/acp-protocol.generated'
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

function createDevinListingConnection() {
  const setConfigOption = vi.fn(async (configId: string, value: string) => {
    expect(configId).toBe('model')
    return { configOptions: devinConfigOptions(value) }
  })
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => DELETABLE_INITIALIZE,
    start: async () => ({
      kind: 'new' as const,
      sessionId: 'devin-list-1',
      response: { sessionId: 'devin-list-1', configOptions: devinConfigOptions('swe-2-1-medium') }
    }),
    setConfigOption,
    deleteSession: async () => ({}),
    close: async () => undefined
  }
  return { connection, setConfigOption }
}

describe('readSessionModels on-demand effort probing', () => {
  it('probes only demanded Devin models', async () => {
    const initial = createDevinListingConnection()
    const listed = await readSessionModels(DEVIN_LAUNCH_SPEC, LISTING, initial.connection, '/repo')
    expect(initial.setConfigOption).not.toHaveBeenCalled()
    expect(listed.attemptedModels).toEqual([])
    expect(listed.models.find((model) => model.id === 'kimi-k2-6')?.effortsKnown).toBe(false)

    const thinking = createDevinListingConnection()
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

    const nonThinking = createDevinListingConnection()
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
})
