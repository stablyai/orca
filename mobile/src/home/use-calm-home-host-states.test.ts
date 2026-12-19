import { describe, expect, it } from 'vitest'
import {
  CALM_STATUS_HEALTHY_HOLD_MS,
  CALM_STATUS_REVEAL_DELAY_MS
} from '../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import {
  classifyHomeHostConnection,
  homeUnreachableHostIds,
  projectHomeHostConnections,
  type HomeHostConnections
} from './home-host-connection-projection'
import { EMPTY_CALM_HOME_HOST_STATES, stepCalmHomeHostStates } from './use-calm-home-host-states'

const t = (_key: string, fallback?: string) => fallback ?? _key
const MAC = { id: 'mac-1', name: 'My Mac', endpoint: 'wss://mac.local:4040' }

function liveConnections(
  overrides: Partial<{
    pairingRejected: boolean
    relayHostReachability:
      | 'connecting'
      | 'host-offline'
      | 'signed-out'
      | 'credential-refused'
      | 'unreachable'
  }> = {}
): HomeHostConnections {
  return projectHomeHostConnections([
    {
      hostId: MAC.id,
      path: 'relay',
      pendingPath: null,
      pairingRejected: overrides.pairingRejected ?? false,
      relayHostReachability: overrides.relayHostReachability ?? 'connecting'
    }
  ])
}

describe('stepCalmHomeHostStates', () => {
  it('keeps a background-suspended Mac calm and reachable across return until reconnect or grace expiry', () => {
    const connections = liveConnections()
    const connectedAt = 1_000

    const connected = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: connectedAt },
      hostConnections: connections,
      now: connectedAt,
      background: false,
      resumedAt: null
    })
    expect(connected.presented[MAC.id]).toBe('connected')

    // After >30s in background, Relay suspends to disconnected; Home keeps it calm without changing presented identity.
    const suspended = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'disconnected' },
      hostLastConnected: { [MAC.id]: connectedAt },
      hostConnections: connections,
      now: 180_000,
      background: true,
      resumedAt: null
    })
    expect(suspended.presented).toBe(connected.presented)
    expect(suspended.recheckAt).toBeNull()

    // On foreground return, redialing stays calm for the full reveal delay and keeps Home reachable.
    const resumedAt = 240_000
    const onReturn = stepCalmHomeHostStates(suspended, {
      hostStates: { [MAC.id]: 'disconnected' },
      hostLastConnected: { [MAC.id]: connectedAt },
      hostConnections: connections,
      now: resumedAt,
      background: false,
      resumedAt
    })
    expect(onReturn.presented).toBe(connected.presented)
    expect(onReturn.recheckAt).toBe(resumedAt + CALM_STATUS_REVEAL_DELAY_MS)
    const homeInputs = {
      autoConnectHostIds: [MAC.id],
      hostAttempts: { [MAC.id]: 0 },
      hostConnections: connections,
      hostLastConnected: { [MAC.id]: connectedAt },
      hostStates: onReturn.presented
    }
    expect(homeUnreachableHostIds([MAC], homeInputs, resumedAt, t)).toEqual([])
    expect(classifyHomeHostConnection(MAC, homeInputs, t, resumedAt).state).toBe('connected')

    // Reconnect within the calm window never flashes disconnected; settles to idle after healthy hold.
    const reconnected = stepCalmHomeHostStates(onReturn, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: resumedAt + 1_200 },
      hostConnections: connections,
      now: resumedAt + 1_200,
      background: false,
      resumedAt
    })
    expect(reconnected.presented[MAC.id]).toBe('connected')
    const settled = stepCalmHomeHostStates(reconnected, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: resumedAt + 1_200 },
      hostConnections: connections,
      now: resumedAt + 1_200 + CALM_STATUS_HEALTHY_HOLD_MS,
      background: false,
      resumedAt
    })
    expect(settled.recheckAt).toBeNull()

    // If redial fails past the grace window, Home reveals the real disconnected state and marks it unreachable.
    const expired = stepCalmHomeHostStates(onReturn, {
      hostStates: { [MAC.id]: 'disconnected' },
      hostLastConnected: { [MAC.id]: connectedAt },
      hostConnections: connections,
      now: resumedAt + CALM_STATUS_REVEAL_DELAY_MS,
      background: false,
      resumedAt
    })
    expect(expired.presented[MAC.id]).toBe('disconnected')
    expect(expired.recheckAt).toBeNull()
    expect(
      homeUnreachableHostIds(
        [MAC],
        { ...homeInputs, hostStates: expired.presented },
        resumedAt + CALM_STATUS_REVEAL_DELAY_MS,
        t
      )
    ).toEqual([MAC.id])
  })

  it('reveals non-healing states immediately: initial connect, auth-failed, confirmed offline verdicts, and manual disconnect', () => {
    const connections = liveConnections()
    const connected = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: connections,
      now: 1_000,
      background: false,
      resumedAt: null
    })

    // Never-connected cold launch reveals connecting immediately, then connected immediately when ready.
    const cold = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
      hostStates: { [MAC.id]: 'connecting' },
      hostLastConnected: { [MAC.id]: null },
      hostConnections: connections,
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(cold.presented[MAC.id]).toBe('connecting')
    const coldConnected = stepCalmHomeHostStates(cold, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: 2_200 },
      hostConnections: connections,
      now: 2_200,
      background: false,
      resumedAt: null
    })
    expect(coldConnected.presented[MAC.id]).toBe('connected')

    // Auth failure and pairing rejection bypass calm hold.
    const authFailed = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'auth-failed' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: connections,
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(authFailed.presented[MAC.id]).toBe('auth-failed')

    const pairingRejected = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'disconnected' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: liveConnections({ pairingRejected: true }),
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(pairingRejected.presented[MAC.id]).toBe('disconnected')

    // Confirmed Relay host-offline verdict bypasses calm hold.
    const hostOffline = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'reconnecting' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: liveConnections({ relayHostReachability: 'host-offline' }),
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(hostOffline.presented[MAC.id]).toBe('reconnecting')

    // Manual disconnect removes the client from hostConnections and must reveal immediately.
    const manualDisconnect = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'disconnected' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: projectHomeHostConnections([]),
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(manualDisconnect.presented[MAC.id]).toBe('disconnected')
  })

  it('keeps the same outage clock when a flapping host reconnects briefly and redrops', () => {
    const connections = liveConnections()
    const connected = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: connections,
      now: 1_000,
      background: false,
      resumedAt: null
    })
    const dropped = stepCalmHomeHostStates(connected, {
      hostStates: { [MAC.id]: 'reconnecting' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: connections,
      now: 10_000,
      background: false,
      resumedAt: null
    })
    // Brief connect shorter than healthy hold still presents connected, then redrop keeps original downSince.
    const blipConnected = stepCalmHomeHostStates(dropped, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: 13_000 },
      hostConnections: connections,
      now: 13_000,
      background: false,
      resumedAt: null
    })
    expect(blipConnected.presented[MAC.id]).toBe('connected')

    const redropped = stepCalmHomeHostStates(blipConnected, {
      hostStates: { [MAC.id]: 'reconnecting' },
      hostLastConnected: { [MAC.id]: 13_000 },
      hostConnections: connections,
      now: 13_500,
      background: false,
      resumedAt: null
    })
    expect(redropped.presented[MAC.id]).toBe('connected')
    expect(redropped.recheckAt).toBe(10_000 + CALM_STATUS_REVEAL_DELAY_MS)

    const revealed = stepCalmHomeHostStates(redropped, {
      hostStates: { [MAC.id]: 'reconnecting' },
      hostLastConnected: { [MAC.id]: 13_000 },
      hostConnections: connections,
      now: 10_000 + CALM_STATUS_REVEAL_DELAY_MS,
      background: false,
      resumedAt: null
    })
    expect(revealed.presented[MAC.id]).toBe('reconnecting')
  })

  it('prunes removed hosts from reveals and presented state', () => {
    const connected = stepCalmHomeHostStates(EMPTY_CALM_HOME_HOST_STATES, {
      hostStates: { [MAC.id]: 'connected' },
      hostLastConnected: { [MAC.id]: 1_000 },
      hostConnections: liveConnections(),
      now: 1_000,
      background: false,
      resumedAt: null
    })
    const removed = stepCalmHomeHostStates(connected, {
      hostStates: {},
      hostLastConnected: {},
      hostConnections: projectHomeHostConnections([]),
      now: 2_000,
      background: false,
      resumedAt: null
    })
    expect(Object.keys(removed.reveals)).toEqual([])
    expect(Object.keys(removed.presented)).toEqual([])
  })
})
