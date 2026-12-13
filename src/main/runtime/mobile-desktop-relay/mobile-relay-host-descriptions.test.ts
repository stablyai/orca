import { describe, expect, it } from 'vitest'
import { describeRelayHostListing, toMobileRelayHost } from './mobile-relay-host-descriptions'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileDesktopRelayHostListing } from './mobile-desktop-relay-hosts'

// Phones read these flags, not health, to explain a WSL host the desktop can't reach (#52540).
function describedWslHost(
  flags: Pick<
    MobileDesktopRelayHostListing,
    'stoppedOnDesktop' | 'unavailableOnDesktop' | 'idleOnDesktop'
  >
) {
  return describeRelayHostListing({
    environments: [
      {
        id: 'env-wsl',
        name: 'Ubuntu',
        wslDistro: 'Ubuntu-24.04',
        pairingRevision: 1,
        runtimeId: 'rt-wsl',
        ...flags
      }
    ],
    // The relay's host list drops a not-ready WSL host's status.
    statusByEnvironmentId: new Map(),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  })[0]
}

describe('describeRelayHostListing for a WSL host the desktop has not connected', () => {
  it('lists a stopped host as connecting, with its flag and distro', () => {
    expect(describedWslHost({ stoppedOnDesktop: true })).toMatchObject({
      health: 'connecting',
      relay: 'unavailable',
      stoppedOnDesktop: true,
      wsl: { distro: 'Ubuntu-24.04' }
    })
  })

  it('lists an unconnected host as connecting, with its flag and distro', () => {
    expect(describedWslHost({ unavailableOnDesktop: true })).toMatchObject({
      health: 'connecting',
      relay: 'unavailable',
      unavailableOnDesktop: true,
      wsl: { distro: 'Ubuntu-24.04' }
    })
  })
})

describe('toMobileRelayHost runtimeId', () => {
  const described = (status: RuntimeEnvironmentStatus['status']) =>
    describeRelayHostListing({
      environments: [{ id: 'env-1', name: 'Build box', pairingRevision: 1, runtimeId: 'rt-store' }],
      statusByEnvironmentId: new Map([['env-1', { status, checkedAt: 1 }]]),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    })[0]!

  it('sends the verified status’s process, not the stored one, so it changes with health', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only runtimeId is read here.
    const verified = described({ runtimeId: 'rt-live' } as RuntimeStatus)
    expect(toMobileRelayHost(verified).runtimeId).toBe('rt-live')
    expect(toMobileRelayHost(described(null))).not.toHaveProperty('runtimeId')
  })
})

describe('describeRelayHostListing for a WSL host Orca stopped idle', () => {
  // A phone's own call may wake it, so it stays listed; paired clients only follow it awake.
  it('tells paired clients it is idle, so their own streams and reads leave it asleep', () => {
    expect(describedWslHost({ idleOnDesktop: true })?.wsl).toEqual({
      distro: 'Ubuntu-24.04',
      idle: true
    })
    expect(describedWslHost({})?.wsl).toEqual({ distro: 'Ubuntu-24.04' })
  })
})
