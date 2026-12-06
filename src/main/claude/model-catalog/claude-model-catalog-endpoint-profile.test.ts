import { describe, expect, it } from 'vitest'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import {
  endpointCatalogInputStamp,
  withEndpointProfileModels
} from './claude-model-catalog-endpoint-profile'

const profile = { id: 'p1', env: {}, models: ['m-a', 'm-b'], defaultModel: 'm-b' }
const observation: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: false,
  models: [{ id: 'sonnet', label: 'Sonnet', isDefault: true, efforts: [] }],
  fastModeSupport: { supported: true },
  unavailable: { reason: 'notSignedIn', account: 'system' }
}

describe('Claude model catalog on an endpoint profile', () => {
  it('offers the profile models with its default, and no sign-in refusal', () => {
    const result = withEndpointProfileModels(observation, profile)
    expect(result.models.map((model) => [model.id, model.isDefault])).toEqual([
      ['m-a', false],
      ['m-b', true]
    ])
    expect(result.unavailable).toBeUndefined()
    expect(result.fastModeSupport).toBeUndefined()
  })

  it('keeps the CLI listing without a profile or without tested models', () => {
    expect(withEndpointProfileModels(observation, undefined)).toBe(observation)
    expect(withEndpointProfileModels(observation, { ...profile, models: [] })).toBe(observation)
  })

  it('keys the cache on the profile, its models and its default', () => {
    const base = endpointCatalogInputStamp('stamp', profile)
    expect(base).not.toBe('stamp')
    expect(endpointCatalogInputStamp('stamp', { ...profile, id: 'p2' })).not.toBe(base)
    expect(endpointCatalogInputStamp('stamp', { ...profile, models: ['m-a'] })).not.toBe(base)
    expect(endpointCatalogInputStamp('stamp', { ...profile, defaultModel: 'm-a' })).not.toBe(base)
    expect(endpointCatalogInputStamp('stamp', { ...profile })).toBe(base)
    expect(endpointCatalogInputStamp('stamp', undefined)).toBe('stamp')
    expect(endpointCatalogInputStamp(undefined, profile)).toBeUndefined()
  })
})
