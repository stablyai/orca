import { describe, expect, it } from 'vitest'
import type {
  FederationLeaseEvent,
  FederationServerLease
} from '../../../shared/orchestration/federation/federation-lease-contract'
import { leaseSightings } from './fleet-trigger-sightings'

const noDb = () => {
  throw new Error('read only when an automation listens')
}

function lease(environmentId: string): FederationServerLease {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sightings read only the id and reasons.
  return {
    environmentId,
    awayReason: 'laptop_silent',
    lostReason: 'away_ttl'
  } as FederationServerLease
}

function kinds(events: FederationLeaseEvent[]): string[] {
  const offline = new Set<string>()
  return events.flatMap((event) =>
    leaseSightings(noDb, event, offline, 1_000).map((sighting) => sighting.event)
  )
}

describe('fleet trigger sightings', () => {
  it('sees a host going away then lost as one offline, and back only once it was offline', () => {
    expect(
      kinds([
        { kind: 'server_recovered', lease: lease('env-1') },
        { kind: 'server_away', lease: lease('env-1'), dispatchIds: [] },
        { kind: 'server_lost', lease: lease('env-1'), dispatchIds: [] },
        { kind: 'server_woke', lease: lease('env-1'), dispatchIds: [] },
        { kind: 'server_recovered', lease: lease('env-1') }
      ])
    ).toEqual(['host_offline', 'host_back'])
  })
})
