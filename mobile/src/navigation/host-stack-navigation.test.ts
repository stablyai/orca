import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  coordinateHostStackNavigation,
  HOST_GROUP_ROUTE,
  HOST_PUSH_COMMIT_WAIT_MS,
  type HostStackNavigationState,
  type HostStackRootNavigation,
  type HostStackRouteTarget
} from './host-stack-navigation'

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
// The host's route has committed, but its screen still waits to mount its stack.
const HOST_MOUNTING: HostStackNavigationState = {
  key: 'root',
  index: 1,
  routes: [{ name: 'index' }, { name: 'h' }]
}
const room = (groupId: string): HostStackRouteTarget => ({
  name: HOST_GROUP_ROUTE,
  params: { hostId: 'desktop', groupId }
})

let state: HostStackNavigationState = HOME
const listeners = new Set<() => void>()
const dispatch = vi.fn()
const push = vi.fn()
const navigation: HostStackRootNavigation = {
  addListener: (_event, listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  dispatch,
  getState: () => state
}
const router = { push, replace: vi.fn() }
const commit = (next: HostStackNavigationState) => {
  state = next
  listeners.forEach((listener) => listener())
}

beforeEach(() => {
  vi.useFakeTimers()
  state = HOME
})
afterEach(() => {
  vi.useRealTimers()
  listeners.clear()
  vi.clearAllMocks()
})

it('lets a host push that never commits neither hold the next open nor land later', () => {
  const first = coordinateHostStackNavigation(null, navigation, router, 'desktop', room('old'))
  vi.advanceTimersByTime(HOST_PUSH_COMMIT_WAIT_MS)
  coordinateHostStackNavigation(first, navigation, router, 'desktop', room('new'))
  expect(push).toHaveBeenCalledTimes(2)

  commit(HOST_LIST)
  expect(dispatch.mock.calls).toEqual([
    [{ type: 'PUSH', target: 'host-stack', payload: room('new') }]
  ])
})

it('still opens the room once a slow host screen mounts its stack', () => {
  coordinateHostStackNavigation(null, navigation, router, 'desktop', room('g1'))
  commit(HOST_MOUNTING)
  vi.advanceTimersByTime(HOST_PUSH_COMMIT_WAIT_MS)

  commit(HOST_LIST)
  expect(dispatch.mock.calls).toEqual([
    [{ type: 'PUSH', target: 'host-stack', payload: room('g1') }]
  ])
})
