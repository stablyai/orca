import { describe, expect, it } from 'vitest'
import type { AgentModelCatalogSuccess } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { withEndpointProfileModels as onProfile } from '../runtime/agent-session/model-catalog/endpoint-profile-model-catalog-probe'
import {
  endpointProfileListingStamp,
  endpointProfileModelRows,
  type EndpointProfilePicker
} from './endpoint-profile-model-picker'

const withEndpointProfileModels = (
  listing: AgentModelCatalogSuccess,
  agent: 'claude' | 'pi',
  picker: EndpointProfilePicker
) => onProfile(listing, agent, picker, endpointProfileModelRows)

const picker = { id: 'p1', models: ['vendor/m-a', 'm-b'], defaultModel: 'm-b' }
const listing: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: false,
  models: [
    { id: 'sonnet', label: 'Sonnet', isDefault: true, efforts: [] },
    {
      id: 'orca-endpoint-profile/m-b',
      label: 'M B',
      isDefault: false,
      efforts: [{ value: 'high', label: 'High' }]
    }
  ],
  fastModeSupport: { supported: true },
  unavailable: { reason: 'notSignedIn', account: 'system' }
}

describe('endpoint profile model picker', () => {
  it('offers only the profile models, in the agent ids, with no sign-in refusal', () => {
    const claude = withEndpointProfileModels(listing, 'claude', picker)
    expect(claude.models.map((model) => [model.id, model.isDefault])).toEqual([
      ['m-b', true],
      ['vendor/m-a', false]
    ])
    expect(claude.unavailable).toBeUndefined()
    expect(claude.fastModeSupport).toBeUndefined()
    expect(claude.complete).toBe(true)
    const pi = withEndpointProfileModels(listing, 'pi', picker)
    expect(pi.models.map((model) => [model.id, model.label, model.efforts.length])).toEqual([
      ['orca-endpoint-profile/m-b', 'M B', 1],
      ['orca-endpoint-profile/vendor/m-a', 'vendor/m-a', 0]
    ])
  })

  it('keeps the model a chat runs now and a profile with no tested models', () => {
    expect(
      endpointProfileModelRows(listing.models, 'claude', picker, 'sonnet').map((row) => row.id)
    ).toEqual(['m-b', 'vendor/m-a', 'sonnet'])
    expect(withEndpointProfileModels(listing, 'claude', { id: 'p1', models: [] })).toBe(listing)
  })

  it('keys the listing on the profile, its models and its default', () => {
    const base = endpointProfileListingStamp('stamp', picker)
    expect(base).not.toBe('stamp')
    expect(endpointProfileListingStamp('stamp', { ...picker, id: 'p2' })).not.toBe(base)
    expect(endpointProfileListingStamp('stamp', { ...picker, models: ['m-b'] })).not.toBe(base)
    expect(
      endpointProfileListingStamp('stamp', { ...picker, defaultModel: 'vendor/m-a' })
    ).not.toBe(base)
    expect(endpointProfileListingStamp('stamp', { ...picker })).toBe(base)
    expect(endpointProfileListingStamp('stamp', undefined)).toBe('stamp')
    expect(endpointProfileListingStamp(undefined, picker)).toBeUndefined()
  })
})
