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
  let reads = 0
  return {
    /** How many times the state was read since the last count. */
    takeReads: () => {
      const taken = reads
      reads = 0
      return taken
    },
    getState: () => {
      reads += 1
      return state
    },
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
const catalog = vi.hoisted(() => ({
  refreshFresh: vi.fn(async (_machineId?: string) => []),
  forget: vi.fn((_machineIds: readonly string[]) => {})
}))

vi.mock('@/store/index', () => ({ useAppStore: store }))
vi.mock('./relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: catalog.refreshFresh,
  forgetRelayedWslMachines: catalog.forget,
  setRelayedWslHostStatusStore: vi.fn()
}))

import { replaceMapEntries } from '@/store/record-transitions/keyed-record-transitions'
import { installRelayedWslHostStatuses } from './relayed-wsl-host-status-install'

const staleListeners = new Set<(pairedEnvironmentId: string) => void>()
beforeEach(() => {
  catalog.refreshFresh.mockClear()
  catalog.forget.mockClear()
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
  noteRelayedWslMachinesListed(['win', 'pc'], relayedWslContactEpoch())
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

it('looks at machine contact for a machine’s own status, not for each relayed host’s answer', () => {
  setRelayedWslHosts([awake])
  let state = contact(true)
  store.setState(state)
  const uninstall = installRelayedWslHostStatuses()
  const write = (id: string, runtimeId: string): number => {
    state = {
      ...state,
      runtimeStatusByEnvironmentId: replaceMapEntries(state.runtimeStatusByEnvironmentId, [
        [id, { status: { runtimeId } }]
      ])
    }
    store.takeReads()
    store.setState(state)
    // The store is read once per machine whose contact is looked at.
    return store.takeReads()
  }

  expect(write(awake.environmentId, 'wsl-1')).toBe(0)
  expect(write('win', 'r2')).toBe(1)

  // A machine listed since the last look is looked at on the next answer, then not again.
  const other = { ...awake, environmentId: 'relayed-wsl:pc:Debian', pairedEnvironmentId: 'pc' }
  setRelayedWslHosts([awake, other])
  expect(write(awake.environmentId, 'wsl-2')).toBe(2)
  expect(isFollowableRelayedWslHost(other)).toBe(false)
  expect(write(awake.environmentId, 'wsl-3')).toBe(0)
  uninstall()
})

it('forgets the WSL hosts of a paired machine once it is removed, and only then', () => {
  const paired = (...ids: string[]) => ({
    ...contact(true),
    runtimeEnvironments: ids.map((id) => ({ id }))
  })
  store.setState(paired('win', 'pc'))
  const uninstall = installRelayedWslHostStatuses()

  // Contact alone changing removes no machine.
  store.setState({ ...paired('win', 'pc'), runtimeStatusByEnvironmentId: new Map() })
  store.setState(paired('win', 'pc', 'mac'))
  expect(catalog.forget).not.toHaveBeenCalled()

  store.setState(paired('pc', 'mac'))
  expect(catalog.forget.mock.calls).toEqual([[['win']]])
  uninstall()
  store.setState(paired('mac'))
  expect(catalog.forget).toHaveBeenCalledTimes(1)
})
