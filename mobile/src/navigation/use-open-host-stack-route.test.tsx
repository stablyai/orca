import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { HOST_GROUP_ROUTE, HOST_SESSION_ROUTE } from './host-stack-navigation'
import type { HostStackNavigationState, HostStackRouteTarget } from './host-stack-navigation'
import { useOpenHostStackRoute } from './use-open-host-stack-route'

const nav = vi.hoisted(() => {
  const root: { state: HostStackNavigationState | undefined } = { state: undefined }
  return {
    ...root,
    listeners: new Set<() => void>(),
    dispatch: vi.fn(),
    push: vi.fn(),
    replace: vi.fn()
  }
})

vi.mock('expo-router', () => {
  const router = { push: nav.push, replace: nav.replace }
  const navigation = {
    addListener: (_event: 'state', listener: () => void) => {
      nav.listeners.add(listener)
      return () => nav.listeners.delete(listener)
    },
    dispatch: nav.dispatch
  }
  const container = { isReady: () => true, getRootState: () => nav.state }
  return {
    useRouter: () => router,
    useNavigation: () => navigation,
    useNavigationContainerRef: () => container
  }
})

const HOME: HostStackNavigationState = { key: 'root', index: 0, routes: [{ name: 'index' }] }
const HOST_LIST: HostStackNavigationState = {
  key: 'root',
  index: 1,
  routes: [
    { name: 'index' },
    {
      name: 'h',
      state: {
        key: 'host-stack',
        index: 0,
        routes: [{ key: 'list', name: '[hostId]/index', params: { hostId: 'desktop' } }]
      }
    }
  ]
}
const ROOM: HostStackRouteTarget = {
  name: HOST_GROUP_ROUTE,
  params: { hostId: 'desktop', groupId: 'g1' }
}
const CHAT: HostStackRouteTarget = {
  name: HOST_SESSION_ROUTE,
  params: { hostId: 'desktop', worktreeId: 'w1' }
}

let renderers: ReactTestRenderer[] = []
afterEach(() => {
  act(() => renderers.forEach((renderer) => renderer.unmount()))
  renderers = []
  nav.listeners.clear()
  vi.clearAllMocks()
})

function mountOpener(): (hostId: string, target: HostStackRouteTarget) => void {
  let open: ((hostId: string, target: HostStackRouteTarget) => void) | undefined
  function Opener() {
    open = useOpenHostStackRoute(true)
    return null
  }
  act(() => {
    renderers.push(create(createElement(Opener)))
  })
  return (hostId, target) => open?.(hostId, target)
}

it('opens a later link for the same host after the screen that sent it unmounts', () => {
  nav.state = HOME
  const openRoom = mountOpener()
  const openChat = mountOpener()
  act(() => openRoom('desktop', ROOM))
  act(() => openChat('desktop', CHAT))
  expect(nav.push).toHaveBeenCalledTimes(1)
  // The second link's screen finishes before the host's screen commits.
  act(() => renderers.pop()?.unmount())

  nav.state = HOST_LIST
  act(() => nav.listeners.forEach((listener) => listener()))
  expect(nav.dispatch).toHaveBeenCalledTimes(1)
  expect(nav.dispatch).toHaveBeenCalledWith({
    type: 'SET_PARAMS',
    target: 'host-stack',
    source: 'list',
    payload: { params: { open: encodeURIComponent('/h/desktop/session/w1') } }
  })
})

it('opens a later link for the same host after the screen that started the open unmounts', () => {
  nav.state = HOME
  const openRoom = mountOpener()
  const openChat = mountOpener()
  act(() => openChat('desktop', CHAT))
  act(() => openRoom('desktop', ROOM))
  expect(nav.push).toHaveBeenCalledTimes(1)
  // The first link's screen finishes before the host's screen commits.
  act(() => renderers.pop()?.unmount())

  nav.state = HOST_LIST
  act(() => nav.listeners.forEach((listener) => listener()))
  expect(nav.dispatch).toHaveBeenCalledTimes(1)
  expect(nav.dispatch).toHaveBeenCalledWith({ type: 'PUSH', target: 'host-stack', payload: ROOM })
})
