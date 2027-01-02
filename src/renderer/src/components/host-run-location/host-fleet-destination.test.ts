import { describe, expect, it } from 'vitest'
import { hostFleetDestination } from './host-fleet-destination'
import type { HostRunLocationView } from './use-host-run-location'

const localRegistry = (environmentId: string): HostRunLocationView['registry'] => ({
  facts: { hostClass: 'server', labels: {}, trust: 'owner' },
  coordinator: { kind: 'local' },
  environmentId
})

describe('hostFleetDestination', () => {
  it('opens a paired server that runs its own Fleet, not this computer’s registry row for it', () => {
    expect(
      hostFleetDestination({
        location: {
          hostId: 'runtime:env-a',
          name: 'Server A',
          kind: 'coordinator',
          pool: null,
          trust: 'owner'
        },
        registry: localRegistry('env-a'),
        ownFleet: true
      })
    ).toEqual({ target: { kind: 'environment', environmentId: 'env-a' }, label: 'Server A' })
  })
})
