import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { SharedAndroidDevices } from './shared-android-devices'

it('routes input by share identity and revokes existing viewers when the owner leaves', async () => {
  const hub = new SharedAndroidDevices()
  const input = vi.fn()
  const first = hub.publish('first', 'Android', input)
  const other = hub.publish('other', 'Android', vi.fn())
  try {
    expect(first.id).not.toBe(other.id)
    const url = await hub.get(first.id).open()
    const socket = new WebSocket(
      url.replace('http:', 'ws:').replace('stream.scrcpy', 'control.scrcpy')
    )
    await once(socket, 'open')
    const touch = { type: 'begin', x: 0.2, y: 0.8 }
    socket.send(JSON.stringify(touch))
    await vi.waitFor(() => expect(input).toHaveBeenCalledWith(JSON.stringify(touch)))
    const closed = once(socket, 'close')
    first.close()
    await closed
    expect(hub.ownsUrl(url)).toBe(false)
    expect(() => hub.get(first.id)).toThrow()
    expect(hub.list().map((device) => device.id)).toEqual([other.id])
  } finally {
    first.close()
    other.close()
  }
})
