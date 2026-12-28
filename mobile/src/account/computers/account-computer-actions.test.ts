import { createElement, type ComponentType } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HomeComputer } from './account-computers'
import type { PhoneComputersState } from './phone-computers'

// Losing a pairing, and showing one person's computer to another: what the screens do around the list.

type App = {
  signInKey: string | null | undefined
  account: 'unknown' | 'off' | { account: { email: string } | null }
  computers: PhoneComputersState
  path: 'lan' | 'relay'
  rejected: boolean
  asked: number
  focused: boolean
  opened: string[]
  redialed: string[]
  pushed: unknown[]
  left: boolean
  title: string | undefined
}
const fresh = vi.hoisted(() => (): App => ({
  signInKey: 'me',
  account: { account: { email: 'alex@example.com' } },
  computers: { list: null, problem: null },
  path: 'lan',
  rejected: false,
  asked: 0,
  focused: true,
  opened: [],
  redialed: [],
  pushed: [],
  left: false,
  title: undefined
}))
const app = vi.hoisted((): { now: App } => ({ now: fresh() }))

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: unknown }) => children
}))
vi.mock('lucide-react-native', () => ({ ChevronLeft: null, CircleAlert: null, WifiOff: null }))
vi.mock('expo-router', () => {
  const router = { push: (to: unknown) => void app.now.pushed.push(to) }
  return { useRouter: () => router, useIsFocused: () => app.now.focused }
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
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: async () => [] }))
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
    getState: () => 'auth-failed',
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
    refresh: async () => void (app.now.asked += 1),
    open: ({ name }: { name: string }) => (app.now.opened.push(name), new Promise(() => {}))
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
  problem: null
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

it('leaves when the phone lost its stored sign-in', async () => {
  app.now.signInKey = undefined
  // Off is also what an unreadable keychain gives, which may be read a moment later.
  app.now.account = 'off'
  await openPage('studio')
  expect(app.now.left).toBe(false)
  app.now.account = { account: null }
  await openPage('studio')
  expect(app.now.left).toBe(true)
})

it('asks for the list on a computer’s own page, before it offers Remove for long', async () => {
  const { useIsAccountComputer } = await import('./use-account-computers')
  let onAccount: boolean | undefined
  const Page = () => ((onAccount = useIsAccountComputer(scanned)), null)
  app.now.focused = false
  await draw(Page, {})
  expect(app.now.asked).toBe(0)
  app.now.focused = true
  await draw(() => Page(), {})
  expect({ onAccount, asked: app.now.asked }).toEqual({ onAccount: false, asked: 1 })
  app.now.computers = list(listed('studio', 'Studio Mac'))
  await draw(() => Page(), {})
  expect(onAccount).toBe(true)
})

it('pairs anew on Reconnect only a computer from the sign-in that refuses the phone', async () => {
  const { useHomeReconnect } = await import('../../home/use-home-computer-actions')
  let reconnect: ReturnType<typeof useHomeReconnect> = null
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
})

it('drops the question about removing once the computer is on the account, for good', async () => {
  const { useRemoveQuestion } = await import('../../home/use-home-computer-actions')
  let question: ReturnType<typeof useRemoveQuestion> | undefined
  const Home = ({ state }: { state: PhoneComputersState }) => (
    (question = useRemoveQuestion(state)),
    null
  )
  await draw(Home, { state: list() })
  await act(async () => question?.[1](scanned))
  expect(question?.[0]).toBe(scanned)
  await draw(Home, { state: list(listed('studio', 'Studio Mac')) })
  expect(question?.[0]).toBeNull()
  await draw(Home, { state: list() })
  expect(question?.[0]).toBeNull()
})
