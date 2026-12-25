import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkStateType, type NetworkState } from 'expo-network'
import { connectivityHandoffs } from '../../transport/connection/connectivity-handoff'

let appStateHandler: ((state: string) => void) | null = null
let networkHandler: ((state: NetworkState) => void) | null = null
let initialState: Promise<NetworkState>
let currentIp: string | null = '192.168.1.42'
let currentOs = 'android'
let currentAppState = 'active'
const getIpAddressAsyncMock = vi.fn(() =>
  currentIp === null ? Promise.reject(new Error('ip unavailable')) : Promise.resolve(currentIp)
)
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return currentOs
    }
  },
  AppState: {
    get currentState() {
      return currentAppState
    },
    addEventListener: (_e: string, h: (s: string) => void) => (
      (appStateHandler = h),
      { remove: () => void (appStateHandler = null) }
    )
  }
}))
vi.mock('expo-network', () => ({
  NetworkStateType: { WIFI: 'WIFI', CELLULAR: 'CELLULAR', NONE: 'NONE', UNKNOWN: 'UNKNOWN' },
  addNetworkStateListener: (h: (s: NetworkState) => void) => (
    (networkHandler = h),
    { remove: () => void (networkHandler = null) }
  ),
  getNetworkStateAsync: () => initialState,
  getIpAddressAsync: () => getIpAddressAsyncMock()
}))
import { subscribeConnectionRevivalTriggers } from './connection-revival-triggers'
const net = (type: NetworkStateType, isConnected: boolean, isInternetReachable = isConnected) =>
  ({ type, isConnected, isInternetReachable }) satisfies NetworkState
const flush = () => new Promise<void>((r) => setTimeout(r, 0))
const fire = (type: NetworkStateType, connected: boolean, reachable = connected) => {
  networkHandler?.(net(type, connected, reachable))
  return flush()
}
describe('subscribeConnectionRevivalTriggers', () => {
  beforeEach(() => {
    currentOs = 'android'
    currentAppState = 'active'
    currentIp = '192.168.1.42'
    initialState = Promise.resolve(net(NetworkStateType.WIFI, true))
    getIpAddressAsyncMock.mockClear()
  })
  afterEach(() => void (appStateHandler = networkHandler = null))

  it('deduplicates Android repeats on unchanged IP while nudging IP, type, and offline cold start', async () => {
    const reasons: ('app-resume' | 'network-change')[] = []
    const unsub = subscribeConnectionRevivalTriggers((r) => reasons.push(r))
    await flush()
    const handoffs = connectivityHandoffs.current()
    for (let i = 0; i < 16; i++) {
      await fire(NetworkStateType.WIFI, true)
    }
    expect([reasons, connectivityHandoffs.current()]).toEqual([[], handoffs])
    currentIp = '100.64.1.2'
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    currentIp = '10.0.5.19'
    await fire(NetworkStateType.WIFI, true, false)
    currentIp = '0.0.0.0'
    await fire(NetworkStateType.CELLULAR, true)
    currentIp = '100.64.2.3'
    await fire(NetworkStateType.CELLULAR, true)
    currentAppState = 'background'
    appStateHandler?.('background')
    currentAppState = 'active'
    appStateHandler?.('active')
    expect([reasons, connectivityHandoffs.current()]).toEqual([
      ['network-change', 'network-change', 'network-change', 'network-change', 'app-resume'],
      handoffs + 1
    ])
    unsub()
    currentIp = '0.0.0.0'
    initialState = Promise.resolve(net(NetworkStateType.NONE, false))
    const cold: ('app-resume' | 'network-change')[] = []
    const unsubCold = subscribeConnectionRevivalTriggers((r) => cold.push(r))
    await flush()
    currentIp = '192.168.1.42'
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect([cold, connectivityHandoffs.current()]).toEqual([['network-change'], handoffs + 2])
    unsubCold()
  })

  it('deduplicates iOS repeats while nudging genuine IP, VPN, cellular, and offline-to-online transitions', async () => {
    currentOs = 'ios'
    const reasons: ('app-resume' | 'network-change')[] = []
    const unsub = subscribeConnectionRevivalTriggers((r) => reasons.push(r))
    await flush()

    for (let i = 0; i < 8; i++) {
      await fire(NetworkStateType.WIFI, true)
    }
    expect(reasons).toEqual([])

    // Wi-Fi subnet change nudges once; repeats on the new IP are suppressed.
    currentIp = '10.0.5.19'
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect(reasons).toHaveLength(1)

    // Offline -> online Wi-Fi nudges once; repeats stay quiet.
    await fire(NetworkStateType.NONE, false)
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect(reasons).toHaveLength(2)

    // Wi-Fi -> VPN (UNKNOWN on iOS) nudges once; repeated UNKNOWN callbacks stay quiet.
    await fire(NetworkStateType.UNKNOWN, true)
    await fire(NetworkStateType.UNKNOWN, true)
    await fire(NetworkStateType.UNKNOWN, true)
    expect(reasons).toHaveLength(3)

    // VPN on Wi-Fi -> VPN on cellular drops en0 IPv4 to 0.0.0.0: nudges once, then suppresses repeats.
    currentIp = '0.0.0.0'
    await fire(NetworkStateType.UNKNOWN, true)
    await fire(NetworkStateType.UNKNOWN, true)
    expect(reasons).toHaveLength(4)

    // VPN returning to Wi-Fi restores en0 IPv4: nudges once.
    currentIp = '192.168.1.42'
    await fire(NetworkStateType.UNKNOWN, true)
    await fire(NetworkStateType.UNKNOWN, true)
    expect(reasons).toHaveLength(5)

    // Real iOS cellular returns 0.0.0.0 (no en* IPv4): type change nudges once, repeats inside 60s stay quiet.
    currentIp = '0.0.0.0'
    await fire(NetworkStateType.CELLULAR, true)
    await fire(NetworkStateType.CELLULAR, true)
    await fire(NetworkStateType.CELLULAR, true)
    expect(reasons).toHaveLength(6)

    // Rejected or empty IP lookup stays quiet across repeated callbacks.
    currentIp = null
    await fire(NetworkStateType.CELLULAR, true)
    currentIp = ''
    await fire(NetworkStateType.CELLULAR, true)
    expect(reasons).toHaveLength(6)

    // Offline cold start on iOS nudges once connectivity arrives.
    unsub()
    currentIp = '0.0.0.0'
    initialState = Promise.resolve(net(NetworkStateType.NONE, false))
    const cold: ('app-resume' | 'network-change')[] = []
    const unsubCold = subscribeConnectionRevivalTriggers((r) => cold.push(r))
    await flush()
    currentIp = '192.168.1.42'
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect(cold).toEqual(['network-change'])
    unsubCold()
  })

  it('skips IP lookups on web so expo-network never fetches external IP services', async () => {
    currentOs = 'web'
    const reasons: ('app-resume' | 'network-change')[] = []
    const unsub = subscribeConnectionRevivalTriggers((r) => reasons.push(r))
    await flush()
    await fire(NetworkStateType.UNKNOWN, true)
    currentAppState = 'background'
    appStateHandler?.('background')
    currentAppState = 'active'
    appStateHandler?.('active')
    await flush()
    expect(reasons).toEqual(['network-change', 'app-resume'])
    expect(getIpAddressAsyncMock).not.toHaveBeenCalled()
    unsub()
  })
})
