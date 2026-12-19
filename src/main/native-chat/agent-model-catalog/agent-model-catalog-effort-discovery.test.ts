import { expect, it, vi } from 'vitest'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import type { InFlightListing } from './agent-model-catalog-lister'

it('demands effort probing for a selected Goose model with unknown efforts', () => {
  const fingerprint = 'goose:test'
  const entry: AgentModelCatalogEntry = {
    agent: 'goose',
    fingerprint,
    discovered: null,
    live: null,
    configured: null,
    models: [
      { id: 'gpt-5.2', label: 'gpt-5.2', isDefault: false, efforts: [] },
      {
        id: 'claude-sonnet-4-5',
        label: 'claude-sonnet-4-5',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ],
    origin: 'probe',
    fetchedAt: 1
  }
  const flight: InFlightListing = {
    agent: 'goose',
    targets: new Set(),
    current: () => true,
    hold: () => {},
    flush: vi.fn(),
    promise: Promise.resolve(null),
    finish: () => {},
    cleanup: () => {}
  }
  const discovery = createAgentModelEffortDiscovery({
    entries: new Map([[fingerprint, entry]]),
    refreshes: new Map([[fingerprint, flight]]),
    attempts: new Map(),
    failed: () => false,
    now: () => 1,
    cap: 10
  })

  expect(discovery.due(fingerprint, 'claude-sonnet-4-5')).toBe(true)
  discovery.demand(fingerprint, 'claude-sonnet-4-5')
  expect([...flight.targets]).toEqual(['claude-sonnet-4-5'])
  expect(flight.flush).toHaveBeenCalledWith('claude-sonnet-4-5')
})
