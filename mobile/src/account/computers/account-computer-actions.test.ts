import { createElement, type ComponentType } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { getHostListActionSheetActions } from '../../host-list-action-sheet-actions'
import { translate } from '../../i18n/mobile-i18n'
import { forgetLastPush } from '../../navigation/repeated-push'
import type { HomeComputer } from './account-computers'
import type { PhoneComputersState } from './phone-computers'

// Losing a pairing, and showing one person's computer to another: what the screens do around the list.

type App = {
  signInKey: string | null | undefined
  account: 'unknown' | 'off' | { account: { email: string } | null }
  computers: PhoneComputersState
  path: 'lan' | 'relay'
  rejected: boolean
  refusedByRelay: boolean
  connected: boolean
  tellState: () => void
  renewal: AbortSignal | undefined
  opened: string[]
  stored: HostProfile[]
  redialed: string[]
  pushed: unknown[]
  left: boolean
  title: string | undefined
}
const fresh = vi.hoisted(() => (): App => ({
  signInKey: 'me',
  account: { account: { email: 'alex@example.com' } },
  computers: { list: null, known: null, problem: null, connecting: false },
  path: 'lan',
  rejected: false,
  refusedByRelay: false,
  connected: false,
  tellState: () => {},
  renewal: undefined,
  opened: [],
  stored: [],
  redialed: [],
  pushed: [],
  left: false,
  title: undefined
}))
const app = vi.hoisted((): { now: App } => ({ now: fresh() }))

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: unknown }) => children
}))
vi.mock('lucide-react-native', () =>
  Object.fromEntries(
    ['Activity', 'ChevronLeft', 'CircleAlert', 'Edit3', 'PowerOff', 'RefreshCw', 'WifiOff'].map(
      (name) => [name, null]
    )
  )
)
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  const router = { push: (to: unknown) => void app.now.pushed.push(to) }
  return {
    useRouter: () => router,
    useIsFocused: () => true,
    useLocalSearchParams: () => ({ hostId: 'host-1' }),
    useFocusEffect: (effect: () => () => void) => useEffect(effect, [effect])
  }
})
vi.mock('../../components/nav-bar/NavBar', () => ({
  NavBar: ({ title }: { title?: string }) => ((app.now.title = title), null)
}))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: () => null }))
vi.mock('../../components/feedback/MobileStateView', () => ({ MobileStateView: () => null }))
vi.mock('../screens/AccountUnreachable', () => ({ AccountUnreachable: () => null }))
vi.mock('../screens/use-leave-for-home', () => ({
  useLeaveForHome: (leave: boolean) => void (app.now.left = leave)
}))
vi.mock('../../host-route-exit', () => ({ leaveHostRoute: () => {} }))
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => app.now.stored,
  loadHosts: async () => app.now.stored,
  peekHosts: () => null
}))
vi.mock('../../host-catalog/host-metadata-store', () => ({ isLeftover: () => false }))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: () => null,
  useThemedStyles: () => ({})
}))
vi.mock('../../i18n/use-mobile-translation', async () => {
  const { translate } = await import('../../i18n/mobile-i18n')
  return { useMobileTranslation: () => translate }
})
vi.mock('../../diagnostics/connection/connection-revival-signal', () => ({
  subscribeConnectionRevival: () => () => {}
}))
vi.mock('../../transport/connection/client-context', () => {
  const clients = {
    isPairingRejected: () => app.now.rejected,
    getRelayHostReachability: () => (app.now.refusedByRelay ? 'credential-refused' : 'connecting'),
    getState: () => (app.now.connected ? 'connected' : 'auth-failed'),
    subscribeHostState: (_id: string, listener: () => void) => (
      (app.now.tellState = listener),
      () => {}
    ),
    getActivePath: () => app.now.path,
    forceReconnect: async (id: string) => void app.now.redialed.push(id)
  }
  return { useRpcClientContext: () => clients }
})
vi.mock('../phone-account', () => ({
  accountOn: (state: App['account']) => (typeof state === 'object' ? state : null),
  usePhoneAccountState: () => app.now.account,
  phoneAccount: { subscribe: () => () => {}, signInKey: () => app.now.signInKey }
}))
vi.mock('../sign-in-service-url', () => ({ computersServiceUrl: 'https://computers.example.com' }))
vi.mock('./phone-computers', () => ({
  phoneComputers: {
    subscribe: () => () => {},
    getState: () => app.now.computers,
    refresh: async () => {},
    open: ({ name }: { name: string }, signal: AbortSignal) => {
      app.now.opened.push(name)
      app.now.renewal = signal
      return new Promise(() => {})
    }
  }
}))

const listed = (publicKey: string, name: string) => ({
  computerId: publicKey,
  publicKey,
  name,
  platform: 'darwin',
  online: true
})
const list = (...computers: ReturnType<typeof listed>[]): PhoneComputersState => ({
  list: {
    computers,
    keys: computers.map((one) => one.publicKey),
    unused: [],
    complete: true,
    settled: true
  },
  known: null,
  problem: null,
  connecting: false
})
const scanned: HomeComputer = {
  id: 'host-1',
  name: 'Studio Mac',
  endpoint: 'ws://192.168.1.2:6768',
  publicKeyB64: 'studio',
  lastConnected: 1,
  credentialStatus: 'ready',
  profile: null
}

const paired: HostProfile = {
  id: 'host-1',
  name: 'Studio Mac',
  endpoint: 'ws://192.168.1.2:6768',
  deviceToken: 'token',
  publicKeyB64: 'studio',
  lastConnected: 1
}

let drawn: ReactTestRenderer | undefined
async function draw<P extends object>(component: ComponentType<P>, props: P) {
  await act(async () => {
    const element = createElement(component, props)
    if (drawn) {
      drawn.update(element)
    } else {
      drawn = create(element)
    }
  })
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  app.now = fresh()
})
afterEach(async () => {
  await act(async () => drawn?.unmount())
  drawn = undefined
})

async function openPage(publicKey: string) {
  const { OpenAccountComputer } = await import('../screens/OpenAccountComputer')
  await draw(OpenAccountComputer, { publicKey, renew: false, onOpened })
}
const onOpened = () => {}

it('lists in the settings only what Home shows, and reads again once the account is known', async () => {
  const { useReadOnFocus, useShown, useShownHosts } = await import('./use-account-computers')
  const own = { ...paired, id: 'host-2', publicKeyB64: 'office', openedBy: 'me' }
  let reads = 0
  const read = () => ((reads += 1), () => {})
  let names: unknown
  const Page = () => {
    useReadOnFocus(read)
    names = [useShownHosts(), useShown(app.now.stored)].map((all) => all?.map((one) => one.id))
    return null
  }
  Object.assign(app.now, { signInKey: undefined, stored: [paired] })
  await draw(Page, {})
  expect(names).toEqual([['host-1'], ['host-1']])
  Object.assign(app.now, { signInKey: 'me', stored: [paired, own] })
  await draw(Page, {})
  expect(reads).toBe(2)
  expect(names).toEqual([
    ['host-1', 'host-2'],
    ['host-1', 'host-2']
  ])
  app.now.computers = list(listed('studio', 'Studio Mac'))
  await draw(Page, {})
  expect(names).toEqual([['host-1'], ['host-1']])
})

it('names only the computer that is being opened', async () => {
  app.now.computers = list(listed('studio', 'Studio Mac'))
  await openPage('studio')
  app.now.computers = list()
  await openPage('studio')
  expect(app.now.title).toBe('Studio Mac')
  await openPage('office')
  expect(app.now.title).toBeUndefined()
})

it('leaves once another person signed in, and opens nothing for them', async () => {
  app.now.signInKey = undefined
  app.now.account = 'unknown'
  app.now.computers = list(listed('studio', 'Studio Mac'))
  await openPage('studio')
  expect(app.now.left).toBe(false)
  Object.assign(app.now, { signInKey: 'me', account: fresh().account })
  await openPage('studio')
  expect(app.now).toMatchObject({ left: false, opened: ['Studio Mac'] })
  app.now.signInKey = 'you'
  await openPage('studio')
  expect(app.now).toMatchObject({ left: true, opened: ['Studio Mac'], title: undefined })
})

it('stays when the keychain could be read after all', async () => {
  app.now.account = 'off'
  await openPage('studio')
  expect(app.now.left).toBe(false)
})

it.each([
  ['the phone lost its stored sign-in', { account: null }],
  // What that gives without a connection, and what a keychain gives that can't be read.
  ['it can’t be told who is signed in', 'off' as const]
])('leaves when %s', async (_name, account) => {
  app.now.signInKey = undefined
  app.now.account = 'unknown'
  await openPage('studio')
  expect(app.now.left).toBe(false)
  app.now.account = account
  await openPage('studio')
  expect(app.now.left).toBe(true)
})

it('pairs anew on Reconnect only a computer from the sign-in that refuses the phone', async () => {
  const { useHomeReconnect } = await import('../../home/use-home-computer-actions')
  let reconnect: ReturnType<typeof useHomeReconnect> | null = null
  const Home = ({ host }: { host: HomeComputer }) => ((reconnect = useHomeReconnect([host])), null)
  const tap = async (host: HomeComputer) => {
    await draw(Home, { host })
    await reconnect?.(host.id)
  }
  await tap(scanned)
  // Over the relay one refusal is no proof.
  app.now.path = 'relay'
  await tap({ ...scanned, openedBy: 'me' })
  expect(app.now).toMatchObject({ pushed: [], redialed: ['host-1', 'host-1'] })
  app.now.rejected = true
  await tap({ ...scanned, openedBy: 'me' })
  expect(app.now.redialed).toHaveLength(2)
  expect(app.now.pushed).toEqual([
    { pathname: '/open-computer', params: { key: 'studio', renew: '1' } }
  ])
  // Removed on the computer, a phone away from it hears only the relay's refusal.
  Object.assign(app.now, { rejected: false, refusedByRelay: true })
  // A later tap, not the second half of a double tap.
  forgetLastPush()
  await tap({ ...scanned, openedBy: 'me' })
  expect(app.now.redialed).toHaveLength(2)
  expect(app.now.pushed).toHaveLength(2)
})

it('gives the page back, and ends the renewal, once the computer lets the phone in after all', async () => {
  const { withRenewal } = await import('../screens/with-renewal')
  const Host = () => null
  const Page = withRenewal(Host)
  Object.assign(app.now, {
    path: 'relay',
    refusedByRelay: true,
    stored: [{ ...paired, openedBy: 'me' }],
    computers: list(listed('studio', 'Studio Mac'))
  })
  await draw(Page, {})
  expect(app.now.opened).toEqual(['Studio Mac'])
  expect(drawn?.root.findAllByType(Host)).toHaveLength(0)
  Object.assign(app.now, { refusedByRelay: false, connected: true })
  await act(async () => app.now.tellState())
  expect(drawn?.root.findAllByType(Host)).toHaveLength(1)
  expect(app.now.renewal?.aborted).toBe(true)
})

it('lets the sheet go before Reconnect only where that may open a page', () => {
  const connect = (openedBy?: string) =>
    getHostListActionSheetActions({
      host: { ...paired, openedBy },
      state: 'auth-failed',
      hasEverConnected: true,
      onDismiss: () => {},
      onReconnect: () => {},
      onDisconnect: () => {},
      onDiagnostics: () => {},
      onEdit: () => {},
      onRemove: undefined,
      t: translate
    })[0]
  expect(connect('me')).toMatchObject({ id: 'connect', closeBeforePress: true })
  expect(connect()).toMatchObject({ id: 'connect', closeBeforePress: false })
})

it('closes the sheet of a computer for good once the sign-in that brought it is over', async () => {
  const { useSheetHost } = await import('../../home/use-home-computer-actions')
  const mine = { ...paired, openedBy: 'me' }
  let sheet: ReturnType<typeof useSheetHost> | undefined
  const Home = ({ hosts }: { hosts: HostProfile[] }) => ((sheet = useSheetHost(hosts)), null)
  await draw(Home, { hosts: [mine] })
  await act(async () => sheet?.[1](mine))
  expect(sheet?.[0]).toBe(mine)
  await draw(Home, { hosts: [{ ...paired, openedBy: 'you' }] })
  expect(sheet?.[0]).toBeNull()
  await draw(Home, { hosts: [mine] })
  expect(sheet?.[0]).toBeNull()
  // One paired by code keeps its sheet, as ever.
  await act(async () => sheet?.[1](paired))
  await draw(Home, { hosts: [] })
  expect(sheet?.[0]).toBe(paired)
})

it('drops the question about removing once the computer is on the account, for good', async () => {
  const { useRemoveQuestion } = await import('./use-account-computers')
  let question: ReturnType<typeof useRemoveQuestion> | undefined
  const Page = (_props: { step: number }) => ((question = useRemoveQuestion()), null)
  app.now.computers = list()
  await draw(Page, { step: 1 })
  await act(async () => question?.[1](scanned))
  expect(question?.[0]).toBe(scanned)
  app.now.computers = list(listed('studio', 'Studio Mac'))
  await draw(Page, { step: 2 })
  expect(question?.[0]).toBeNull()
  app.now.computers = list()
  await draw(Page, { step: 3 })
  expect(question?.[0]).toBeNull()
})
