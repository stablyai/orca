// E9 on reconnect: a host can stop idle while this window is away from its machine. The list read
// before the outage must not let anything automatic (streams, bot reads, status reads) reach the
// host on reconnect; only a fresh answer from the machine does.
import { afterEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  isFollowableRelayedWslHost,
  noteRelayedWslMachinesListed,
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
  noteRelayedWslMachinesListed(['win'])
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
    (views, answered) => setRelayedWslHosts(views, answered)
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
    (views, answered) => setRelayedWslHosts(views, answered)
  )
  await catalog.refresh()
  expect(isFollowableRelayedWslHost(awake)).toBe(false)
  contact.stop()
})
