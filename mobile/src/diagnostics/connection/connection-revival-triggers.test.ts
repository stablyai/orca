import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkStateType, type NetworkState } from 'expo-network'
import { connectivityHandoffs } from '../../transport/connection/connectivity-handoff'

let appStateHandler: ((state: string) => void) | null = null
let networkHandler: ((state: NetworkState) => void) | null = null
let initialState: Promise<NetworkState>
let currentIp = '192.168.1.42'
let currentOs = 'android'
let currentAppState = 'active'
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
  getIpAddressAsync: () => Promise.resolve(currentIp)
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
  })
  afterEach(() => void (appStateHandler = networkHandler = null))

  it('deduplicates Android repeats on unchanged IP while nudging IP, type, iOS updates, and offline cold start', async () => {
    const reasons: Array<'app-resume' | 'network-change'> = []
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
    const cold: Array<'app-resume' | 'network-change'> = []
    const unsubCold = subscribeConnectionRevivalTriggers((r) => cold.push(r))
    await flush()
    currentIp = '192.168.1.42'
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect([cold, connectivityHandoffs.current()]).toEqual([['network-change'], handoffs + 2])
    unsubCold()
    currentOs = 'ios'
    const ios: Array<'app-resume' | 'network-change'> = []
    const unsubIos = subscribeConnectionRevivalTriggers((r) => ios.push(r))
    await fire(NetworkStateType.WIFI, true)
    await fire(NetworkStateType.WIFI, true)
    expect(ios).toEqual(['network-change', 'network-change'])
    unsubIos()
  })
})
