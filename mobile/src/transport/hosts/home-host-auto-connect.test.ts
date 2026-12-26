import { describe, expect, it } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  normalizeHomeAutoConnectLimitChoice,
  resolveHomeAutoConnectLimit
} from './home-auto-connect-limit-preference'
import {
  HOME_AUTO_CONNECT_LIMIT,
  HOME_AUTO_CONNECT_MAX_HOSTS,
  reconcileHomeStallState,
  selectHomeAutoConnectHostIds,
  createHomeAutoConnectStallState
} from './home-host-auto-connect'

function makeHost(id: string, lastConnected: number): HostProfile {
  return {
    id,
    name: `Host ${id}`,
    endpoint: `https://example.invalid/${id}`,
    deviceToken: `token-${id}`,
    publicKeyB64: `key-${id}`,
    lastConnected
  }
}

describe('home-host-auto-connect', () => {
  it('raises the default auto-connect limit above 3 so 4 to 6 paired hosts stay connected', () => {
    expect(HOME_AUTO_CONNECT_LIMIT).toBeGreaterThanOrEqual(6)
    expect(HOME_AUTO_CONNECT_MAX_HOSTS).toBeGreaterThanOrEqual(HOME_AUTO_CONNECT_LIMIT)

    const fourHosts = [
      makeHost('h1', 400),
      makeHost('h2', 300),
      makeHost('h3', 200),
      makeHost('h4', 100)
    ]
    expect(selectHomeAutoConnectHostIds(fourHosts)).toEqual(['h1', 'h2', 'h3', 'h4'])

    const tappedFourth = [
      makeHost('h4', 500),
      makeHost('h1', 400),
      makeHost('h2', 300),
      makeHost('h3', 200)
    ]
    expect(selectHomeAutoConnectHostIds(tappedFourth)).toEqual(['h4', 'h1', 'h2', 'h3'])
  })

  it('supports configurable numeric limits and null (all hosts)', () => {
    const hosts = Array.from({ length: 12 }, (_, index) => makeHost(`h${index + 1}`, 1200 - index))

    expect(selectHomeAutoConnectHostIds(hosts, resolveHomeAutoConnectLimit('3'))).toEqual([
      'h1',
      'h2',
      'h3'
    ])
    expect(selectHomeAutoConnectHostIds(hosts, resolveHomeAutoConnectLimit('6'))).toHaveLength(6)
    expect(selectHomeAutoConnectHostIds(hosts, resolveHomeAutoConnectLimit('10'))).toHaveLength(10)
    expect(selectHomeAutoConnectHostIds(hosts, resolveHomeAutoConnectLimit('all'))).toHaveLength(12)

    expect(normalizeHomeAutoConnectLimitChoice('invalid')).toBe('6')
    expect(normalizeHomeAutoConnectLimitChoice('all')).toBe('all')

    const stalled = reconcileHomeStallState(
      createHomeAutoConnectStallState(),
      [],
      hosts,
      null,
      true
    )
    expect(stalled.stalledHostIds.size).toBe(0)
  })

  it('caps numeric limit 10 spillover at HOME_AUTO_CONNECT_MAX_HOSTS while keeping null unbounded', () => {
    const hosts = Array.from({ length: 14 }, (_, index) => makeHost(`h${index + 1}`, 1400 - index))
    const stalled = new Set(['h1', 'h2', 'h3'])

    expect(selectHomeAutoConnectHostIds(hosts, 10, stalled)).toHaveLength(
      HOME_AUTO_CONNECT_MAX_HOSTS
    )
    expect(selectHomeAutoConnectHostIds(hosts, null, stalled)).toHaveLength(14)
  })
})
