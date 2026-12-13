// The entry point wires a paired machine's contact, as the store sees it, to its WSL hosts: a drop
// stops following them and a reconnect reads the machine's list again (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  isFollowableRelayedWslHost,
  noteRelayedWslMachinesListed,
  relayedWslContactEpoch,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

type Statuses = Map<string, { status: unknown }>
type State = {
  runtimeStatusByEnvironmentId: Statuses
  setRuntimeEnvironmentStatus: () => void
  clearRuntimeEnvironmentStatus: () => void
}

const store = vi.hoisted(() => {
  const listeners = new Set<(state: unknown, previous: unknown) => void>()
  let state: unknown
  return {
    getState: () => state,
    setState: (next: unknown) => {
      const previous = state
      state = next
      listeners.forEach((listener) => listener(state, previous))
    },
    subscribe: (listener: (state: unknown, previous: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
})
const catalog = vi.hoisted(() => ({ refreshFresh: vi.fn(async (_machineId?: string) => []) }))

vi.mock('@/store/index', () => ({ useAppStore: store }))
vi.mock('./relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: catalog.refreshFresh,
  setRelayedWslHostStatusStore: vi.fn()
}))

import { installRelayedWslHostStatuses } from './relayed-wsl-host-status-install'

const staleListeners = new Set<(pairedEnvironmentId: string) => void>()
beforeEach(() => {
  catalog.refreshFresh.mockClear()
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        onRelayedWslHostListStale: (listener: (pairedEnvironmentId: string) => void) => {
          staleListeners.add(listener)
          return () => staleListeners.delete(listener)
        }
      }
    }
  })
})

const awake: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}

function contact(live: boolean): State {
  const statuses: Statuses = new Map()
  if (live) {
    statuses.set('win', { status: { runtimeId: 'r' } })
  }
  return {
    runtimeStatusByEnvironmentId: statuses,
    setRuntimeEnvironmentStatus: () => {},
    clearRuntimeEnvironmentStatus: () => {}
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  noteRelayedWslMachinesListed(['win'], relayedWslContactEpoch())
  setRelayedWslHosts([])
})

it('stops following a machine’s hosts when the store loses it, and re-lists when it returns', () => {
  setRelayedWslHosts([awake])
  store.setState(contact(true))
  const uninstall = installRelayedWslHostStatuses()

  store.setState(contact(false))
  expect(isFollowableRelayedWslHost(awake)).toBe(false)
  expect(catalog.refreshFresh).not.toHaveBeenCalled()

  store.setState(contact(true))
  // Only the machine that came back is listed again, never every paired machine.
  expect(catalog.refreshFresh.mock.calls).toEqual([['win']])
  uninstall()

  // Uninstalled, contact changes reach nothing.
  store.setState(contact(false))
  store.setState(contact(true))
  expect(catalog.refreshFresh).toHaveBeenCalledTimes(1)
})

it('reads only that machine’s list each time its relayed-host socket is ready again', () => {
  store.setState(contact(true))
  const uninstall = installRelayedWslHostStatuses()
  staleListeners.forEach((listener) => listener('win'))
  expect(catalog.refreshFresh.mock.calls).toEqual([['win']])
  uninstall()
  expect(staleListeners.size).toBe(0)
})
