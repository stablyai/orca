import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => new Map<string, string>())
const passThrough = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children ?? null
)

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key)
  }
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: 'View',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 393, height: 852 })
}))
vi.mock('expo-router', () => ({
  useGlobalSearchParams: () => ({ hostId: 'paired-first' }),
  usePathname: () => '/h/paired-first'
}))
vi.mock('../layout/use-fold-split', () => ({ useFoldSplit: () => null }))
vi.mock('../components/host-connection/HostProtocolGate', () => ({ HostProtocolGate: passThrough }))
vi.mock('../host-screen/HostScreen', () => ({ HostScreen: () => null }))
vi.mock('../navigation/host-stack', () => ({ HostStack: () => null }))
vi.mock('../dictation/mobile-dictation-host', () => ({ MobileDictationHostProvider: passThrough }))
vi.mock('../dictation/MobileDictationPill', () => ({ MobileDictationPillLayer: () => null }))

import HostGroupLayout from '../../app/h/_layout'
import { selectHomeAutoConnectHostIds } from '../transport/hosts/home-host-auto-connect'
import { loadStoredHostProfiles, writeStoredHostProfiles } from './host-metadata-store'

let tree: ReactTestRenderer | null = null
afterEach(() => act(() => tree?.unmount()))

it('auto-connects a computer opened on a phone ahead of ones paired after it', async () => {
  const pairedAt = { 'paired-first': 1, second: 2, third: 3, fourth: 4 }
  await writeStoredHostProfiles(
    Object.entries(pairedAt).map(([id, lastConnected]) => ({
      id,
      name: id,
      endpoint: 'ws://192.0.2.1:6768',
      publicKeyB64: `key-${id}`,
      lastConnected
    }))
  )
  const autoConnected = async () =>
    selectHomeAutoConnectHostIds(
      (await loadStoredHostProfiles())!.map((host) => ({ ...host, deviceToken: 'token' }))
    )
  expect(await autoConnected()).toEqual(['fourth', 'third', 'second'])

  await act(async () => {
    tree = create(createElement(HostGroupLayout))
  })

  await vi.waitFor(async () =>
    expect(await autoConnected()).toEqual(['paired-first', 'fourth', 'third'])
  )
})
