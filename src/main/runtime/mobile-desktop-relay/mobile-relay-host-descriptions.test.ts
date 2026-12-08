import { describe, expect, it } from 'vitest'
import { describeRelayHostListing } from './mobile-relay-host-descriptions'
import type { MobileDesktopRelayHostListing } from './mobile-desktop-relay-hosts'

// Phones read these flags, not health, to explain a WSL host the desktop can't reach (#52540).
function describedWslHost(
  flags: Pick<MobileDesktopRelayHostListing, 'stoppedOnDesktop' | 'unavailableOnDesktop'>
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
