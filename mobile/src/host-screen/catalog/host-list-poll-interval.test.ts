import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { relayWorkspacesPollInterval } from './host-list-poll-interval'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

const CAPABILITIES = [
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
]

const host = (
  id: `runtime:${string}`,
  health: MobileRelayHost['health'],
  rowChanges?: true
): MobileRelayHost => ({
  hostId: id,
  label: id,
  health,
  relay: 'ready',
  ...(rowChanges ? { rowChanges } : {})
})

describe('relayWorkspacesPollInterval', () => {
  it('relaxes only when every available relayed server advertises rowChanges, and pauses when status is pending', () => {
    expect(
      relayWorkspacesPollInterval({
        paused: false,
        connected: true,
        hostStatusReadable: false,
        hostStatusPending: true,
        hostCapabilities: [],
        eventStreamReady: false
      })
    ).toBe(false)

    const interval = relayWorkspacesPollInterval({
      paused: false,
      connected: true,
      hostStatusReadable: true,
      hostStatusPending: false,
      hostCapabilities: CAPABILITIES,
      eventStreamReady: true
    })
    expect(typeof interval).toBe('function')
    if (typeof interval !== 'function') {
      return
    }

    // All available servers push row changes (disconnected server without rowChanges does not force 3s).
    expect(
      interval({
        hosts: [host('runtime:new', 'available', true), host('runtime:down', 'disconnected')],
        worktrees: []
      })
    ).toBe(30_000)

    // Any available server lacking rowChanges stays on the 3s fallback poll.
    expect(
      interval({
        hosts: [host('runtime:new', 'available', true), host('runtime:old', 'available')],
        worktrees: []
      })
    ).toBe(3000)

    // Before the first read lands, stay on fallback until hosts are known.
    expect(interval(undefined)).toBe(3000)
  })
})
