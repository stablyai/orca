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
  const described = (statusEntry: RuntimeEnvironmentStatus | undefined, installationId?: string) =>
    describeRelayHostListing({
      environments: [
        {
          id: 'env-1',
          name: 'Build box',
          pairingRevision: 1,
          runtimeId: 'rt-store',
          ...(installationId ? { installationId } : {})
        }
      ],
      statusByEnvironmentId: statusEntry ? new Map([['env-1', statusEntry]]) : new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    })[0]!
  const snap = (
    patch: Partial<NonNullable<RuntimeEnvironmentStatus['snapshot']>>
  ): RuntimeEnvironmentStatus => ({
    status: null,
    checkedAt: 2,
    snapshot: {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'unavailable',
      transport: 'disconnected',
      ...patch
    }
  })

  const asStatus = (value: Partial<RuntimeStatus>): RuntimeStatus =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only runtimeId/hostDescriptor.
    value as RuntimeStatus

  it('sends only verified runtimeId and persisted/live installationId unless revoked', () => {
    const live = { status: asStatus({ runtimeId: 'rt-live' }), checkedAt: 1 }
    const withInstall = {
      status: asStatus({ hostDescriptor: { installationId: 'inst-live' } }),
      checkedAt: 1
    }
    const relay = (entry: RuntimeEnvironmentStatus | undefined, installationId?: string) =>
      toMobileRelayHost(described(entry, installationId))
    expect(relay(live).runtimeId).toBe('rt-live')
    expect(relay({ status: null, checkedAt: 1 })).not.toHaveProperty('runtimeId')
    expect(relay(snap({ status: asStatus({ runtimeId: 'rt-stale' }) }))).not.toHaveProperty(
      'runtimeId'
    )
    expect(relay(undefined, 'inst-persisted').installationId).toBe('inst-persisted')
    expect(relay(withInstall, 'inst-persisted').installationId).toBe('inst-live')
    expect(relay(live, 'inst-persisted').installationId).toBeUndefined()
    expect(
      relay(snap({ verification: 'blocked', blockedReason: 'access-revoked' }), 'inst-persisted')
        .installationId
    ).toBeUndefined()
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
