import { createElement, type ComponentType } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'

// What a release does more than before phone sign-in, counted at the edges of the app: nothing.
const count = vi.hoisted(() => ({
  reads: 0,
  subscriptions: 0,
  requests: 0,
  homeward: 0,
  redials: 0
}))

// The computers on the phone, how often they were read, and for which a page wants a connection.
const phone = vi.hoisted(() => ({
  stored: new Array<{ id: string; publicKeyB64: string; endpoint: string }>(),
  lists: 0,
  asked: new Array<string[]>()
}))
vi.mock('../../host-catalog/host-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadHostCatalog: async () => ((phone.lists += 1), phone.stored),
  loadHosts: async () => ((phone.lists += 1), phone.stored)
}))
vi.mock('../../transport/connection/use-all-host-clients', async () => {
  const { useMemo } = await import('react')
  return {
    useAllHostClients: (ids: string[]) =>
      useMemo(() => (ids.length > 0 && phone.asked.push(ids), []), [ids])
  }
})
vi.mock('../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => () => '' }))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', constants: {} },
  AppState: {
    currentState: 'active',
    addEventListener: () => ((count.subscriptions += 1), { remove: () => {} })
  }
}))
vi.mock('expo-constants', () => ({ default: { deviceName: 'Alex’s phone' } }))
vi.mock('expo-web-browser', () => ({}))
vi.mock('expo-crypto', () => ({}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async () => ((count.reads += 1), null)
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    // The relay address memory loads at launch on every phone, signed in or not.
    getItem: async (key: string) => (
      (count.reads += key === 'orca:relay-front-door:v1' ? 0 : 1),
      null
    ),
    multiGet: async () => ((count.reads += 1), [])
  }
}))
vi.mock('../screens/OpenAccountComputer', () => ({ OpenAccountComputer: () => 'opening' }))
vi.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => ((count.homeward += href === '/' ? 1 : 0), null),
  useIsFocused: () => ((count.subscriptions += 1), true),
  useLocalSearchParams: () => ({ hostId: 'scanned', key: 'key' }),
  useRouter: () => ({})
}))
vi.mock('../../transport/connection/client-context', () => ({
  // A computer paired by code that refuses the phone.
  useRpcClientContext: () => ({
    isPairingRejected: () => true,
    getState: () => 'auth-failed',
    getActivePath: () => 'lan',
    subscribeHostState: () => ((count.subscriptions += 1), () => {}),
    forceReconnect: async () => void (count.redials += 1)
  })
}))
vi.mock('../../diagnostics/connection/connection-revival-signal', () => ({
  subscribeConnectionRevival: () => ((count.subscriptions += 1), () => {})
}))

async function draw(component: ComponentType) {
  await act(async () => void create(createElement(component)))
}

async function load(release: boolean) {
  vi.resetModules()
  Object.assign(count, { reads: 0, subscriptions: 0, requests: 0, homeward: 0, redials: 0 })
  Object.assign(phone, { stored: [], lists: 0, asked: [] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('__DEV__', !release)
  // Even with addresses, a release has it off.
  vi.stubEnv('EXPO_PUBLIC_ORCA_ACCOUNT_SERVICE', 'https://login.example.com')
  vi.stubEnv('EXPO_PUBLIC_ORCA_COMPUTERS_SERVICE', 'https://computers.example.com')
  vi.stubGlobal('fetch', async () => ((count.requests += 1), new Response(null, { status: 503 })))
  const { phoneAccount } = await import('../phone-account')
  const { phoneComputers } = await import('./phone-computers')
  const hooks = await import('./use-account-computers')
  const { withRenewal } = await import('../screens/with-renewal')
  const Host = () => null
  phoneAccount.start()
  phoneComputers.start(async () => {})
  const stored: never[] = []
  await draw(() => {
    expect(hooks.useHomeComputers(stored)).toBe(stored)
    hooks.useAccountComputersRefresh(true, true)
    return null
  })
  // A computer paired by code, on its own pages and on Home.
  const scanned = { id: 'scanned', publicKeyB64: 'key' }
  const { useHomeReconnect } = await import('../../home/use-home-computer-actions')
  await draw(() => {
    expect(hooks.useCanRemove(scanned)).toBe(true)
    void useHomeReconnect([scanned])?.('scanned')
    return null
  })
  await phoneComputers.refresh()
  await draw(withRenewal(Host))
  await draw((await import('../../../app/open-computer')).default)
  return { Host, withRenewal }
}

it('reads, asks and listens to nothing in a release, and has no page to open a computer', async () => {
  const { Host, withRenewal } = await load(true)
  expect(count).toEqual({ reads: 0, subscriptions: 0, requests: 0, homeward: 1, redials: 1 })
  expect(withRenewal(Host)).toBe(Host)
})

it('reads the computers of a page once in a release, and leaves none out', async () => {
  await load(true)
  const { useRemotePushCapableHosts } =
    await import('../../notifications/push-registration/use-remote-push-capable-hosts')
  const { useTroubleshootDiagnostics } =
    await import('../../diagnostics/use-troubleshoot-diagnostics')
  let shown: unknown
  const Page = () => {
    const { resolved } = useRemotePushCapableHosts()
    shown = [resolved, useTroubleshootDiagnostics().hostEndpoints]
    return null
  }
  phone.stored = [{ id: 'scanned', publicKeyB64: 'key', endpoint: 'ws://192.168.1.2:6768' }]
  await draw(Page)
  expect(shown).toEqual([false, ['ws://192.168.1.2:6768']])
  expect(phone.asked).toEqual([['scanned']])
  expect(phone.lists).toBe(2)
  expect(count).toMatchObject({ reads: 0, subscriptions: 0, requests: 0 })
})

it('counts all of that where sign-in is on', async () => {
  await load(false)
  expect(count.reads).toBeGreaterThan(0)
  expect(count.requests).toBeGreaterThan(0)
  expect(count.subscriptions).toBeGreaterThan(0)
  expect(count.homeward).toBe(0)
})
