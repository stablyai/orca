import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { SharedAndroidDevices } from './shared-android-devices'

it('routes input by share identity and revokes existing viewers when the owner leaves', async () => {
  const hub = new SharedAndroidDevices()
  const touches: unknown[] = []
  const first = hub.publish('first', 'Android', (message) => touches.push(JSON.parse(message)))
  const other = hub.publish('other', 'Android', vi.fn())
  try {
    expect(first.id).not.toBe(other.id)
    const device = hub.get(first.id)
    device.screenOn = false
    const url = await device.open()
    const socket = new WebSocket(
      url.replace('http:', 'ws:').replace('stream.scrcpy', 'control.scrcpy')
    )
    const display = once(socket, 'message')
    await once(socket, 'open')
    expect((await display)[0].toString()).toBe('screen:off')
    const awake = once(socket, 'message')
    device.screenOn = true
    expect((await awake)[0].toString()).toBe('screen:on')
    const touch = { type: 'begin', x: 0.2, y: 0.8 }
    const second = new WebSocket(socket.url)
    await once(second, 'open')
    const firstTouch = { ...touch, relayPointer: 0 }
    const secondTouch = { ...touch, relayPointer: 1 }
    socket.send(JSON.stringify(touch))
    await vi.waitFor(() => expect(touches).toEqual([firstTouch]))
    second.send(JSON.stringify(firstTouch))
    await vi.waitFor(() => expect(touches).toEqual([firstTouch, secondTouch]))
    second.close()
    await vi.waitFor(() =>
      expect(touches).toEqual([firstTouch, secondTouch, { ...secondTouch, type: 'end' }])
    )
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

it('settles only the current install receipt and rejects a pending install when the publisher leaves', async () => {
  const hub = new SharedAndroidDevices()
  const requests: string[] = []
  const publisher = hub.publish(
    'owner',
    'Android',
    (message) => requests.push(JSON.parse(message).apk.request),
    'host',
    true
  )
  const device = hub.get(publisher.id)
  try {
    const start = device.upload('transfer', { action: 'start', size: 1 }, 'viewer')
    device.acknowledge('stale')
    expect(() => device.upload('other', { action: 'start', size: 1 }, 'viewer')).toThrow(
      'in progress'
    )
    device.acknowledge(requests[0])
    await start
    const install = device.upload('transfer', { action: 'install' }, 'viewer')
    publisher.close()
    await expect(install).rejects.toThrow('no longer shared')
  } finally {
    publisher.close()
  }
})

it('admits a replacement viewer after disconnect and expires a paired encoder with no viewers', async () => {
  const { ScrcpyVideoRegistry } = await import('../scrcpy-video-registry')
  const registry = new ScrcpyVideoRegistry()
  const close = vi.fn()
  registry.register('android', close)
  registry.attachControl('android', { sendControl: () => true, videoSize: () => null })
  const viewers: AbortController[] = []
  const url = await registry.pairedUrl('android')
  const watch = () => {
    const controller = new AbortController()
    viewers.push(controller)
    return fetch(url, { signal: controller.signal })
  }
  try {
    for (let n = 0; n < 8; n++) {
      expect((await watch()).status).toBe(200)
    }
    const refused = await watch()
    expect(refused.status).toBe(503)
    await refused.text()
    viewers[0].abort()
    await vi.waitFor(async () => expect((await watch()).status).toBe(200))
    for (const viewer of viewers) {
      viewer.abort()
    }
    await vi.waitFor(() => expect(registry.isWatched('android')).toBe(false))
    vi.useFakeTimers()
    await registry.pairedUrl('android')
    await vi.advanceTimersByTimeAsync(60_001)
    expect(close).toHaveBeenCalledOnce()
    expect(registry.has('android')).toBe(false)
  } finally {
    vi.useRealTimers()
    for (const viewer of viewers) {
      viewer.abort()
    }
    registry.stop('android')
  }
})

it('relays an iOS simulator video packet and touch input through the server', async () => {
  const hub = new SharedAndroidDevices()
  const send = vi.fn()
  const publisher = hub.publish('owner', 'Simulator', send, 'mac', false, 'ios')
  const stop = new AbortController()
  try {
    expect(hub.list()[0]).toMatchObject({ backend: 'ios', ownerHost: 'mac' })
    const url = await hub.get(publisher.id).open()
    const packet = Buffer.from([0, 0, 0, 2, 2, 42])
    publisher.push(packet)
    const video = await fetch(url, { signal: stop.signal })
    expect((await video.body?.getReader().read())?.value).toEqual(new Uint8Array(packet))
    const socket = new WebSocket(
      url.replace('http:', 'ws:').replace('stream.avcc', 'control.simulator')
    )
    await once(socket, 'open')
    const { encodeServeSimTouchFrame } =
      await import('../../../shared/emulator/emulator-touch-frame')
    const touch = Buffer.from(encodeServeSimTouchFrame({ type: 'end', x: 0.5, y: 0.5 }))
    socket.send(touch)
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        JSON.stringify({ simulatorInput: touch.toString('base64') })
      )
    )
    socket.close()
  } finally {
    stop.abort()
    publisher.close()
  }
})

it('replays a full cached keyframe and its deltas to a late HTTP viewer', async () => {
  const { ScrcpyVideoRegistry } = await import('../scrcpy-video-registry')
  const registry = new ScrcpyVideoRegistry()
  registry.register('phone', () => {})
  registry.attachControl('phone', { sendControl: () => true, videoSize: () => null })
  const stop = new AbortController()
  try {
    const frame = {
      config: false,
      keyFrame: true,
      pts: '0',
      bytes: new ArrayBuffer(5 * 1024 * 1024)
    }
    registry.pushFrame('phone', frame)
    registry.pushFrame('phone', { ...frame, keyFrame: false, bytes: Uint8Array.of(42).buffer })
    const response = await fetch(await registry.pairedUrl('phone'), { signal: stop.signal })
    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error('Expected a video stream')
    }
    let received = 0
    let lastByte: number | undefined
    while (received < frame.bytes.byteLength + 11) {
      const chunk = await reader.read()
      if (chunk.done) {
        break
      }
      received += chunk.value.length
      lastByte = chunk.value.at(-1)
    }
    expect(lastByte).toBe(42)
  } finally {
    stop.abort()
    registry.stop('phone')
  }
})
