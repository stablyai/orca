import { expect, it } from 'vitest'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import { createBridgeVerdictHold, type DesktopBound } from './bridge-host-verdict-hold'

it('never sends a delete on a later connection than the one it was asked for on', () => {
  let connected = false
  let status: HostStatusReply | null = null
  const refused: string[] = []
  const sent: string[] = []
  const hold = createBridgeVerdictHold(
    () => status,
    (id, error) => refused.push(`${id} ${String(error)}`),
    () => connected
  )
  const ask = (id: string, method: string, failWhenDisconnected?: true): DesktopBound => ({
    v: 1,
    type: 'request',
    id,
    method,
    options: { failWhenDisconnected }
  })

  hold.admit(ask('offline', 'bots.delete', true))
  hold.admit(ask('list', 'bots.list'))
  expect(refused).toEqual(['offline Error: Not connected: bots.delete'])

  connected = true
  hold.admit(ask('dropped', 'bots.delete', true))
  expect(refused).toHaveLength(1)
  connected = false
  hold.connectionLost()
  expect(refused).toEqual([
    'offline Error: Not connected: bots.delete',
    'dropped Error: Not connected: bots.delete'
  ])

  connected = true
  hold.admit(ask('online', 'bots.update', true))
  status = { protocolVersion: 1, minCompatibleMobileVersion: 1, capabilities: [] }
  hold.publish(
    () => {},
    (message) => sent.push(message.id)
  )
  expect(sent).toEqual(['list', 'online'])
})
