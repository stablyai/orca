// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CALM_STATUS_HEALTHY_HOLD_MS,
  CALM_STATUS_REVEAL_DELAY_MS
} from '../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import type { ConnectionState } from '../transport/connection/connection-state'
import { recordSocketDeadlineAppState } from '../transport/connection/socket-deadline-clock'
import {
  classifyHomeHostConnection,
  homeUnreachableHostIds,
  projectHomeHostConnections,
  type HomeHostConnections
} from './home-host-connection-projection'
import {
  EMPTY_CALM_HOME_HOST_STATES,
  stepCalmHomeHostStates,
  useCalmHomeHostStates
} from './use-calm-home-host-states'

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

function stepMac(
  previous: typeof EMPTY_CALM_HOME_HOST_STATES,
  state: ConnectionState,
  now: number,
  options: {
    lastConnectedAt?: number | null
    hostConnections?: HomeHostConnections
    background?: boolean
    resumedAt?: number | null
  } = {}
) {
  return stepCalmHomeHostStates(previous, {
    hostStates: { [MAC.id]: state },
    hostLastConnected: {
      [MAC.id]: options.lastConnectedAt === undefined ? 1_000 : options.lastConnectedAt
    },
    hostConnections: options.hostConnections ?? liveConnections(),
    now,
    background: options.background ?? false,
    resumedAt: options.resumedAt ?? null
  })
}

describe('stepCalmHomeHostStates', () => {
  it('keeps a background-suspended Mac calm and reachable across return until reconnect or grace expiry', () => {
    const connections = liveConnections()
    const connectedAt = 1_000

    const connected = stepMac(EMPTY_CALM_HOME_HOST_STATES, 'connected', connectedAt, {
      hostConnections: connections
    })
    expect(connected.presented[MAC.id]).toBe('connected')

    // After >30s in background, Relay suspends to disconnected; Home keeps it calm without changing presented identity.
    const suspended = stepMac(connected, 'disconnected', 180_000, {
      hostConnections: connections,
      background: true
    })
    expect(suspended.presented).toBe(connected.presented)
    expect(suspended.recheckAt).toBeNull()

    // On foreground return, redialing stays calm for the full reveal delay and keeps Home reachable.
    const resumedAt = 240_000
    const onReturn = stepMac(suspended, 'disconnected', resumedAt, {
      hostConnections: connections,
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
    const reconnected = stepMac(onReturn, 'connected', resumedAt + 1_200, {
      lastConnectedAt: resumedAt + 1_200,
      hostConnections: connections,
      resumedAt
    })
    expect(reconnected.presented[MAC.id]).toBe('connected')
    const settled = stepMac(
      reconnected,
      'connected',
      resumedAt + 1_200 + CALM_STATUS_HEALTHY_HOLD_MS,
      { lastConnectedAt: resumedAt + 1_200, hostConnections: connections, resumedAt }
    )
    expect(settled.recheckAt).toBeNull()

    // If redial fails past the grace window, Home reveals the real disconnected state and marks it unreachable.
    const expired = stepMac(onReturn, 'disconnected', resumedAt + CALM_STATUS_REVEAL_DELAY_MS, {
      hostConnections: connections,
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
    const connected = stepMac(EMPTY_CALM_HOME_HOST_STATES, 'connected', 1_000)

    // Never-connected cold launch reveals connecting immediately, then connected immediately when ready.
    const cold = stepMac(EMPTY_CALM_HOME_HOST_STATES, 'connecting', 2_000, {
      lastConnectedAt: null
    })
    expect(cold.presented[MAC.id]).toBe('connecting')
    expect(cold.recheckAt).toBeNull()
    const coldConnected = stepMac(cold, 'connected', 2_200, { lastConnectedAt: 2_200 })
    expect(coldConnected.presented[MAC.id]).toBe('connected')
    expect(coldConnected.recheckAt).toBeNull()

    // Auth failure, pairing rejection, confirmed Relay offline, and manual disconnect bypass calm hold.
    expect(stepMac(connected, 'auth-failed', 2_000).presented[MAC.id]).toBe('auth-failed')
    expect(
      stepMac(connected, 'disconnected', 2_000, {
        hostConnections: liveConnections({ pairingRejected: true })
      }).presented[MAC.id]
    ).toBe('disconnected')
    expect(
      stepMac(connected, 'reconnecting', 2_000, {
        hostConnections: liveConnections({ relayHostReachability: 'host-offline' })
      }).presented[MAC.id]
    ).toBe('reconnecting')
    expect(
      stepMac(connected, 'disconnected', 2_000, {
        hostConnections: projectHomeHostConnections([])
      }).presented[MAC.id]
    ).toBe('disconnected')
  })

  it('keeps the same outage clock when a flapping host reconnects briefly and redrops', () => {
    const connected = stepMac(EMPTY_CALM_HOME_HOST_STATES, 'connected', 1_000)
    const dropped = stepMac(connected, 'reconnecting', 10_000)
    // Brief connect shorter than healthy hold still presents connected, then redrop keeps original downSince.
    const blipConnected = stepMac(dropped, 'connected', 13_000, { lastConnectedAt: 13_000 })
    expect(blipConnected.presented[MAC.id]).toBe('connected')

    const redropped = stepMac(blipConnected, 'reconnecting', 13_500, { lastConnectedAt: 13_000 })
    expect(redropped.presented[MAC.id]).toBe('connected')
    expect(redropped.recheckAt).toBe(10_000 + CALM_STATUS_REVEAL_DELAY_MS)

    const revealed = stepMac(redropped, 'reconnecting', 10_000 + CALM_STATUS_REVEAL_DELAY_MS, {
      lastConnectedAt: 13_000
    })
    expect(revealed.presented[MAC.id]).toBe('reconnecting')
  })

  it('prunes removed hosts from reveals and presented state', () => {
    const connected = stepMac(EMPTY_CALM_HOME_HOST_STATES, 'connected', 1_000)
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

describe('useCalmHomeHostStates', () => {
  afterEach(() => {
    recordSocketDeadlineAppState('active')
    vi.useRealTimers()
  })

  it('projects immediate transitions synchronously without double-committing and settles calm drops without extra renders', () => {
    vi.useFakeTimers({ now: 10_000 })
    const connections = liveConnections()
    const observed: Record<string, ConnectionState>[] = []
    function Probe(props: {
      hostStates: Readonly<Record<string, ConnectionState>>
      hostLastConnected: Readonly<Record<string, number | null>>
      hostConnections: HomeHostConnections
    }) {
      observed.push(
        useCalmHomeHostStates(props.hostStates, props.hostLastConnected, props.hostConnections)
      )
      return null
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    const render = (
      hostStates: Readonly<Record<string, ConnectionState>>,
      hostLastConnected: Readonly<Record<string, number | null>>,
      hostConnections: HomeHostConnections = connections
    ) => {
      act(() => {
        root.render(createElement(Probe, { hostStates, hostLastConnected, hostConnections }))
      })
    }

    try {
      render({}, {})
      expect(observed).toEqual([{}])

      // Catalog load with an already-connected host projects connected on the exact same render (no lag, no 2nd commit).
      render({ [MAC.id]: 'connected' }, { [MAC.id]: 10_000 })
      expect(observed).toHaveLength(2)
      const connectedRef = observed[1]
      expect(connectedRef).toEqual({ [MAC.id]: 'connected' })

      // Background suspend + foreground resume reconnect keeps presented identity stable and settles with zero extra renders.
      act(() => {
        recordSocketDeadlineAppState('background')
      })
      render({ [MAC.id]: 'disconnected' }, { [MAC.id]: 10_000 })
      expect(observed).toHaveLength(3)
      expect(observed[2]).toBe(connectedRef)

      act(() => {
        vi.advanceTimersByTime(60_000)
        recordSocketDeadlineAppState('inactive')
        recordSocketDeadlineAppState('active')
      })
      expect(observed).toHaveLength(3)

      // Reconnecting within the grace window and letting healthy-hold expire triggers zero extra renders.
      render({ [MAC.id]: 'connected' }, { [MAC.id]: Date.now() })
      expect(observed).toHaveLength(4)
      expect(observed[3]).toBe(connectedRef)
      act(() => {
        vi.advanceTimersByTime(CALM_STATUS_HEALTHY_HOLD_MS)
      })
      expect(observed).toHaveLength(4)

      // A foreground drop that outlasts the grace window reveals disconnected once the timer fires.
      render({ [MAC.id]: 'disconnected' }, { [MAC.id]: Date.now() })
      expect(observed).toHaveLength(5)
      expect(observed[4]).toBe(connectedRef)
      act(() => {
        vi.advanceTimersByTime(CALM_STATUS_REVEAL_DELAY_MS)
      })
      expect(observed).toHaveLength(6)
      expect(observed[5]).toEqual({ [MAC.id]: 'disconnected' })

      // Reconnecting after a revealed outage and letting healthy-hold expire triggers zero extra renders,
      // and a later drop gets a fresh calm window without flashing disconnected.
      render({ [MAC.id]: 'connected' }, { [MAC.id]: Date.now() })
      expect(observed).toHaveLength(7)
      expect(observed[6]).toEqual({ [MAC.id]: 'connected' })
      act(() => {
        vi.advanceTimersByTime(CALM_STATUS_HEALTHY_HOLD_MS)
      })
      expect(observed).toHaveLength(7)
      render({ [MAC.id]: 'reconnecting' }, { [MAC.id]: Date.now() })
      expect(observed).toHaveLength(8)
      expect(observed[7]).toBe(observed[6])

      // Immediate host-offline followed by unreachable stays revealed without flashing connected or double-committing.
      render(
        { [MAC.id]: 'reconnecting' },
        { [MAC.id]: Date.now() },
        liveConnections({ relayHostReachability: 'host-offline' })
      )
      expect(observed).toHaveLength(9)
      expect(observed[8]).toEqual({ [MAC.id]: 'reconnecting' })
      render(
        { [MAC.id]: 'reconnecting' },
        { [MAC.id]: Date.now() },
        liveConnections({ relayHostReachability: 'unreachable' })
      )
      expect(observed).toHaveLength(10)
      expect(observed[9]).toBe(observed[8])

      // Unpairing a revealed host and late-loading an already-stale (>5s) drop commit once with no flash.
      render({}, {})
      expect(observed).toHaveLength(11)
      expect(observed[10]).toEqual({})
      render(
        { [MAC.id]: 'disconnected' },
        { [MAC.id]: Date.now() - CALM_STATUS_REVEAL_DELAY_MS - 1_000 }
      )
      expect(observed).toHaveLength(12)
      expect(observed[11]).toEqual({ [MAC.id]: 'disconnected' })
    } finally {
      act(() => {
        root.unmount()
      })
    }
  })
})
