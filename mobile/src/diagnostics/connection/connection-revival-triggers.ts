import { AppState, Platform } from 'react-native'
import { addNetworkStateListener, getIpAddressAsync, getNetworkStateAsync } from 'expo-network'
import { recordSocketDeadlineAppState } from '../../transport/connection/socket-deadline-clock'
import {
  connectivityHandoffs,
  type NetworkStateReport
} from '../../transport/connection/connectivity-handoff'

type ObservedNetworkState = { connected: boolean; reachable: boolean; type: string | null }

const normalizeNetworkState = (state: NetworkStateReport): ObservedNetworkState => {
  const connected = state.isConnected === true
  return {
    connected,
    reachable: connected && state.isInternetReachable !== false,
    type: state.type ?? null
  }
}

const shouldNudgeForNetworkState = (
  previous: ObservedNetworkState,
  next: ObservedNetworkState
): boolean =>
  next.connected &&
  (!previous.connected || (next.reachable && !previous.reachable) || next.type !== previous.type)

const UNKNOWN_IPV4 = '0.0.0.0'
// Rate-limit same-tuple nudges when active link has no IPv4 (e.g. cellular or IPv6-only).
const UNKNOWN_IP_NUDGE_INTERVAL_MS = 60_000

const readCurrentIp = (): Promise<string | null> =>
  Promise.resolve()
    .then(() => getIpAddressAsync())
    .catch(() => null)

// Resume/network handoff can kill sockets without close events and suspend retry timers; nudge recovery from OS signals (#5049).
export function subscribeConnectionRevivalTriggers(
  nudge: (reason: 'app-resume' | 'network-change') => void
): () => void {
  recordSocketDeadlineAppState(AppState.currentState)
  let wasBackgrounded = AppState.currentState === 'background'
  let disposed = false
  let previousNetwork: ObservedNetworkState | null = null
  let lastIp: string | null = null
  let lastUnknownIpNudgeAt: number | null = null
  let readGeneration = 0

  const syncIp = (generation: number, nudgeOnChange: boolean, type: string | undefined): void => {
    void readCurrentIp()
      .then((ip) => {
        if (disposed || readGeneration !== generation || !ip) {
          return
        }
        const canNudge = nudgeOnChange && AppState.currentState !== 'background'
        if (ip === UNKNOWN_IPV4) {
          lastIp = UNKNOWN_IPV4
          const now = Date.now()
          if (
            canNudge &&
            (lastUnknownIpNudgeAt === null ||
              now < lastUnknownIpNudgeAt ||
              now - lastUnknownIpNudgeAt >= UNKNOWN_IP_NUDGE_INTERVAL_MS)
          ) {
            lastUnknownIpNudgeAt = now
            console.log('[net] network changed (unknown IPv4) — nudging clients', { type })
            nudge('network-change')
          }
          return
        }
        lastUnknownIpNudgeAt = null
        const changed = lastIp !== null && ip !== lastIp
        lastIp = ip
        if (canNudge && changed) {
          console.log('[net] network IP changed — nudging clients', { type })
          connectivityHandoffs.notePathChange()
          nudge('network-change')
        }
      })
      .catch(() => {})
  }

  // Native platforms emit repeated identical connected callbacks; web's getIpAddressAsync hits ipify.org.
  const dedupeNativeCallbacks = Platform.OS !== 'web'
  const appStateSub = AppState.addEventListener('change', (next) => {
    recordSocketDeadlineAppState(next)
    if (next === 'background') {
      wasBackgrounded = true
    } else if (next === 'active' && wasBackgrounded) {
      wasBackgrounded = false
      if (dedupeNativeCallbacks) {
        lastIp = null
        lastUnknownIpNudgeAt = Date.now()
        syncIp(++readGeneration, false, undefined)
      }
      nudge('app-resume')
    }
  })
  const networkSub = addNetworkStateListener((state) => {
    const generation = ++readGeneration
    // Offline reports too: a later online one is then a restoration, which Relay redials at once.
    connectivityHandoffs.note(state)
    const next = normalizeNetworkState(state)
    if (!dedupeNativeCallbacks) {
      if (next.connected) {
        console.log('[net] network changed — nudging clients', { type: state.type })
        nudge('network-change')
      }
      return
    }
    const previous = previousNetwork
    previousNetwork = next
    if (!next.connected) {
      lastIp = null
      lastUnknownIpNudgeAt = null
      return
    }
    if (previous === null) {
      lastUnknownIpNudgeAt = Date.now()
      syncIp(generation, false, state.type)
      return
    }
    if (shouldNudgeForNetworkState(previous, next)) {
      lastIp = null
      lastUnknownIpNudgeAt = Date.now()
      syncIp(generation, false, state.type)
      console.log('[net] network changed — nudging clients', { type: state.type })
      nudge('network-change')
      return
    }
    if (AppState.currentState === 'background') {
      return
    }
    // iOS NWPathMonitor and Android onCapabilitiesChanged repeat identical connected tuples; compare active IPv4 to nudge path changes.
    syncIp(generation, true, state.type)
  })
  // Seed baseline when no callback has arrived yet (native listeners may emit nothing while offline).
  if (dedupeNativeCallbacks) {
    const seedGeneration = readGeneration
    try {
      void getNetworkStateAsync()
        .then((state) => {
          if (disposed || previousNetwork !== null) {
            return
          }
          connectivityHandoffs.note(state)
          const normalized = normalizeNetworkState(state)
          previousNetwork = normalized
          if (normalized.connected && readGeneration === seedGeneration) {
            lastUnknownIpNudgeAt = Date.now()
            syncIp(seedGeneration, false, state.type)
          }
        })
        .catch(() => {})
    } catch {
      // Native network reads can be unavailable on unsupported runtimes; fall back to listener events.
    }
  }
  return () => {
    disposed = true
    appStateSub.remove()
    networkSub.remove()
  }
}
