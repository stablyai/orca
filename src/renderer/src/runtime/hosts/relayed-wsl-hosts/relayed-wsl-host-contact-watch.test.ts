// E9 on reconnect: a host can stop idle while this window is away from its machine. The list read
// before the outage must not let anything automatic (streams, bot reads, status reads) reach the
// host on reconnect; only a fresh answer from the machine does.
import { afterEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  isFollowableRelayedWslHost,
  noteRelayedWslMachinesListed,
  relayedWslContactEpoch,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { RelayedWslHostCatalog } from './relayed-wsl-host-catalog'
import { watchRelayedWslMachineContact } from './relayed-wsl-host-contact-watch'

const awake: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}

afterEach(() => {
  noteRelayedWslMachinesListed(['win', 'mac'], relayedWslContactEpoch())
  setRelayedWslHosts([])
})

function machineContact(initially: boolean) {
  let connected = initially
  let notify = () => {}
  const relist = vi.fn()
  const stop = watchRelayedWslMachineContact({
    machineConnected: () => connected,
    subscribe: (listener) => {
      notify = listener
      return () => {}
    },
    relist
  })
  const set = (next: boolean) => {
    connected = next
    notify()
  }
  return { set, relist, stop }
}

it('stops following a machine’s hosts when contact drops, and lists again on reconnect before any', async () => {
  setRelayedWslHosts([awake])
  const contact = machineContact(true)
  expect(isFollowableRelayedWslHost(awake)).toBe(true)

  contact.set(false)
  // The list from before still says awake, but the host may have stopped idle meanwhile.
  expect(isFollowableRelayedWslHost(awake)).toBe(false)

  contact.set(true)
  expect(contact.relist).toHaveBeenCalledTimes(1)
  // Reconnected, yet nothing is followed until the machine answers a fresh list.
  expect(isFollowableRelayedWslHost(awake)).toBe(false)

  // The machine answers that the host is still awake: it is followed again.
  const catalog = new RelayedWslHostCatalog(
    async () => [{ pairedEnvironmentId: 'win', hosts: [awake] }],
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  await catalog.refresh()
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  contact.stop()
})

it('keeps a machine’s hosts unfollowed when its fresh list fails to answer', async () => {
  setRelayedWslHosts([awake])
  const contact = machineContact(true)
  contact.set(false)
  const catalog = new RelayedWslHostCatalog(
    async () => [{ pairedEnvironmentId: 'win', hosts: null }],
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  await catalog.refresh()
  expect(isFollowableRelayedWslHost(awake)).toBe(false)
  contact.stop()
})

it('does not trust a list read that began before the drop and answered after the reconnect', async () => {
  setRelayedWslHosts([awake])
  const contact = machineContact(true)
  // A read is in flight when contact drops; it answers only after contact is back.
  let answerStale: () => void = () => {}
  const stale = new RelayedWslHostCatalog(
    () =>
      new Promise((resolve) => {
        answerStale = () => resolve([{ pairedEnvironmentId: 'win', hosts: [awake] }])
      }),
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  const staleRead = stale.refresh()
  contact.set(false)
  contact.set(true)
  answerStale()
  await staleRead
  // What it carries may be the pre-outage list: the host could have stopped idle meanwhile.
  expect(isFollowableRelayedWslHost(awake)).toBe(false)

  // The read the reconnect asks for, started after it, vouches for the machine again.
  const fresh = new RelayedWslHostCatalog(
    async () => [{ pairedEnvironmentId: 'win', hosts: [awake] }],
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  await fresh.refresh()
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  contact.stop()
})

it('does not trust a read that began during the outage and answered after the reconnect', async () => {
  setRelayedWslHosts([awake])
  const contact = machineContact(true)
  contact.set(false)
  let answer: () => void = () => {}
  const catalog = new RelayedWslHostCatalog(
    () =>
      new Promise((resolve) => {
        answer = () => resolve([{ pairedEnvironmentId: 'win', hosts: [awake] }])
      }),
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  const read = catalog.refresh()
  contact.set(true)
  answer()
  await read
  expect(isFollowableRelayedWslHost(awake)).toBe(false)
  contact.stop()
})

it('marks a machine lost when its hosts were listed after the last look', () => {
  // The watch first looks before any host of this machine is listed.
  const contact = machineContact(true)
  setRelayedWslHosts([awake])
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  // Its next status change is the loss.
  contact.set(false)
  expect(isFollowableRelayedWslHost(awake)).toBe(false)
  contact.stop()
})

it('lists only the machine that came back, not one that stayed in contact', () => {
  const other: RelayedWslHostView = {
    ...awake,
    environmentId: 'relayed-wsl:mac:Debian',
    pairedEnvironmentId: 'mac'
  }
  setRelayedWslHosts([awake, other])
  const live = new Map([
    ['win', true],
    ['mac', true]
  ])
  let notify = () => {}
  const relist = vi.fn()
  const stop = watchRelayedWslMachineContact({
    machineConnected: (machine) => live.get(machine) === true,
    subscribe: (listener) => {
      notify = listener
      return () => {}
    },
    relist
  })
  live.set('win', false)
  notify()
  live.set('win', true)
  notify()
  expect(relist.mock.calls).toEqual([['win']])
  expect(isFollowableRelayedWslHost(other)).toBe(true)

  // Both come back in one store update: each gets its own read.
  relist.mockClear()
  live.set('win', false).set('mac', false)
  notify()
  live.set('win', true).set('mac', true)
  notify()
  expect(relist.mock.calls).toEqual([['win'], ['mac']])
  stop()
})
