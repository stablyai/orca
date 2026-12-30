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

it('keeps a lost delete back while shared agents load, and sends only the shared one', () => {
  let connected = true
  let status: HostStatusReply | null = null
  let loaded = false
  const log: string[] = []
  const send = (message: DesktopBound) => log.push(`sent ${message.id}`)
  const hold = createBridgeVerdictHold(
    () => status,
    (id, error) => log.push(`${id} ${String(error)}`),
    () => connected,
    (message) => loaded && message.id.startsWith('shared'),
    () => loaded
  )
  const ask = (id: string, failWhenDisconnected?: true): boolean =>
    hold.admit({
      v: 1,
      type: 'request',
      id,
      method: 'bots.delete',
      options: { failWhenDisconnected }
    })

  ask('shared-first')
  ask('dropped', true)
  connected = false
  hold.connectionLost()
  ask('offline', true)
  ask('shared-offline', true)
  connected = true
  status = { protocolVersion: 1, minCompatibleMobileVersion: 1, capabilities: [] }
  hold.publish(() => {}, send)
  expect(log).toEqual(['sent shared-first'])
  expect(ask('later')).toBe(true)

  loaded = true
  hold.releaseBypassing(send)
  expect(log).toEqual([
    'sent shared-first',
    'sent shared-offline',
    'dropped Error: Not connected: bots.delete',
    'offline Error: Not connected: bots.delete'
  ])
})
