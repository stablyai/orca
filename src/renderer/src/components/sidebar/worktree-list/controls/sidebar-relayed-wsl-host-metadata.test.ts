// The sidebar's host menu says where a paired machine's WSL host is started or woken.
import { afterEach, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostMetadata } from './sidebar-relayed-wsl-host-metadata'

const view: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'unavailable'
}
const id = toRuntimeExecutionHostId(view.environmentId)

afterEach(() => setRelayedWslHosts([]))

it('tells a stopped host’s user to start it in Quibo on its machine', () => {
  setRelayedWslHosts([{ ...view, stopped: true }])
  expect(relayedWslHostMetadata({ id, health: 'disconnected' }, translate)).toBe(
    'Stopped. Start it in Quibo on Desk PC'
  )
})

it('reads an idle host asleep only while it can be woken', () => {
  setRelayedWslHosts([{ ...view, idle: true }])
  expect(relayedWslHostMetadata({ id, health: 'suspended' }, translate)).toBe('Asleep on Desk PC')
  expect(relayedWslHostMetadata({ id, health: 'disconnected' }, translate)).toBeNull()
})

it('leaves an awake host to the ordinary line', () => {
  setRelayedWslHosts([{ ...view, relay: 'ready' }])
  expect(relayedWslHostMetadata({ id, health: 'available' }, translate)).toBeNull()
})
