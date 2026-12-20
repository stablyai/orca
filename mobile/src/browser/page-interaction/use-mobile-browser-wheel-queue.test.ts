import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createFakeRpcClient,
  flushBridge,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hookMount } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { useMobileBrowserCommands } from './use-mobile-browser-commands'
import { sendMobileInsertText } from './mobile-browser-streamed-clipboard'
import { createBrowserPointerController } from './browser-pointer-controller'
import { computeBrowserFrameGeometry } from './browser-touch-geometry'

const point = { x: 50, y: 200 }
const finger = { ...point, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, now: 0 }

function mountBrowser() {
  const client = createFakeRpcClient()
  const layout = { width: 390, height: 760 }
  const zoom = { scale: 1, offsetX: 0, offsetY: 0 }
  const geometry = computeBrowserFrameGeometry(layout, null)
  const setError = vi.fn()
  let pageParams = () => ({ worktree: 'id:w', page: 'a' })
  let commands!: ReturnType<typeof useMobileBrowserCommands>
  const hook = hookMount(() => {
    commands = useMobileBrowserCommands({
      client,
      pageParams,
      layoutRef: { current: layout },
      frameMetadataRef: { current: null },
      zoomRef: { current: zoom },
      setError,
      onToast: vi.fn(),
      setDialog: vi.fn(),
      sendBrowserRequest: (send) => send(client, pageParams(), {})
    })
  })
  hook.mount()
  onTestFinished(hook.unmount)
  const controller = createBrowserPointerController({
    getGeometry: () => geometry,
    getZoom: () => zoom,
    isPageCovered: () => false,
    onZoom: vi.fn(),
    onClick: vi.fn(),
    onLongPress: vi.fn(),
    onWheel: commands.sendWheel
  })
  const requests = client.requests
  async function reply(index: number, positioned = true) {
    requests[index]!.resolve(rpcSuccess(String(index), positioned ? { positioned: true } : {}))
    await flushBridge()
  }
  const wheel = (dy: number, dx = 0, gesture = 1, anchor = point, touch = true) =>
    commands.sendWheel(anchor, -dx, -dy, gesture, touch)
  return {
    requests,
    reply,
    wheel,
    setError,
    controller,
    get commands() {
      return commands
    },
    changePage() {
      pageParams = () => ({ worktree: 'id:w', page: 'b' })
      hook.update()
    },
    leave: hook.leave,
    methods: () => requests.map((r) => r.method),
    deltas: () => requests.filter((r) => r.method === 'browser.mouseWheel').map((r) => r.args[1]),
    async warm() {
      wheel(10, 0, 0)
      await reply(0)
      await reply(1)
      requests.length = 0
      setError.mockClear()
    }
  }
}

describe('mobile browser wheel delivery', () => {
  it.each([false, true])('keeps both swipe tails while replies stall (warm %s)', async (warm) => {
    const h = mountBrowser()
    if (warm) {
      await h.warm()
    }
    for (const now of [0, 150]) {
      h.controller.pointerDown({ ...finger, now })
      for (let i = 1; i <= 4; i++) {
        h.controller.pointerMove({ ...finger, y: 200 - 20 * i, now: now + 30 * i })
      }
      h.controller.pointerUp({ ...finger, y: 120, now: now + 125 })
    }
    if (!warm) {
      expect(h.methods()).toEqual(['browser.mouseMove'])
      await h.reply(0)
      expect(h.methods()).toEqual(['browser.mouseMove', 'browser.mouseWheel'])
    }
    for (let i = warm ? 0 : 1; i < h.requests.length; i++) {
      await h.reply(i)
    }
    expect(h.deltas()).toMatchObject((warm ? [20, 20, 40, 80] : [20, 60, 80]).map((dy) => ({ dy })))
  })

  it('delivers all 125 pixels including the last 25 on release', async () => {
    const h = mountBrowser()
    await h.warm()
    h.controller.pointerDown(finger)
    h.controller.pointerMove({ ...finger, y: 100, now: 30 })
    h.controller.pointerUp({ ...finger, y: 75, now: 40 })
    expect(h.deltas()).toMatchObject([
      { ...point, dy: 100 },
      { ...point, dy: 25 }
    ])
  })

  it('sums signed jitter under backpressure and pins both axes until the last reply', async () => {
    const h = mountBrowser()
    await h.warm()
    for (const dx of [1, -1, 1, -1, 1, -1]) {
      h.wheel(20, dx)
    }
    expect(h.deltas()).toMatchObject([
      { dx: 1, dy: 20 },
      { dx: -1, dy: 20 }
    ])
    await h.reply(1)
    expect(h.deltas()[2]).toMatchObject({ dx: 0, dy: 80 })
    h.wheel(-20)
    await h.reply(2)
    expect(h.deltas()).toHaveLength(3)
    await h.reply(0)
    expect(h.deltas()[3]).toMatchObject({ dy: -20 })
  })

  it('holds an incompatible anchor, gesture, or input type behind both sends', async () => {
    const h = mountBrowser()
    await h.warm()
    h.wheel(20)
    h.wheel(20, 10)
    await h.reply(0)
    h.wheel(20, -10)
    expect(h.deltas()).toHaveLength(2)
    await h.reply(1)
    const other = { x: 75, y: 200 }
    h.wheel(20, 0, 1, other)
    expect(h.deltas()).toHaveLength(3)
    await h.reply(2)
    h.wheel(20, 0, 1, other, false)
    expect(h.deltas()).toHaveLength(4)
    await h.reply(3)
    h.wheel(20, 0, 2, other)
    expect(h.deltas()).toHaveLength(5)
    await h.reply(4)
    expect(h.deltas().slice(3)).toMatchObject([{ ...other }, { ...other }, { ...other }])
  })

  it('delivers all moving-point batches and fractions at the latest serial position', async () => {
    const h = mountBrowser()
    await h.warm()
    for (let i = 0; i < 6; i++) {
      h.wheel(10.5, 0, 1, { x: 50, y: 200 - i }, false)
    }
    expect(h.deltas()).toMatchObject([{ y: 200, dy: 10 }])
    await h.reply(0)
    expect(h.deltas()).toMatchObject([
      { y: 200, dy: 10 },
      { y: 195, dy: 53 }
    ])
    await h.reply(1)
    expect(h.deltas()).toHaveLength(2)
  })

  it('separates the letterbox tail from pipelined touch at the same edge', async () => {
    const h = mountBrowser()
    await h.warm()
    const edge = { x: 50, y: 0 }
    h.wheel(10, 0, 1, edge, false)
    h.wheel(20.5, 0, 1, edge, false)
    h.wheel(30.5, 0, 1, edge)
    await h.reply(0)
    expect(h.deltas()).toMatchObject([{ dy: 10 }, { dy: 20 }])
    await h.reply(1)
    h.wheel(40.5, 0, 1, edge)
    expect(h.deltas()).toMatchObject([{ dy: 10 }, { dy: 20 }, { dy: 30 }, { dy: 41 }])
  })

  it('bounds a stalled queue to the two latest targets without mixing their deltas', async () => {
    const h = mountBrowser()
    await h.warm()
    h.wheel(10)
    h.wheel(20, 0, 2)
    h.wheel(30, 0, 3)
    h.wheel(40, 0, 3, { x: 100, y: 200 })
    h.wheel(-10, 0, 3)
    await h.reply(0)
    await h.reply(1)
    expect(h.deltas()).toMatchObject([
      { ...point, dy: 10 },
      { x: 100, dy: 40 },
      { ...point, dy: 20 }
    ])
  })

  it('retires both flights and ignores stale replies after a page change and unmount', async () => {
    const h = mountBrowser()
    await h.warm()
    h.wheel(10)
    h.wheel(20)
    h.wheel(30)
    h.changePage()
    h.wheel(40)
    h.wheel(50)
    h.wheel(60)
    await h.reply(1)
    await h.reply(0)
    expect(h.setError).not.toHaveBeenCalled()
    expect(h.deltas()).toMatchObject([
      { dy: 10 },
      { dy: 20 },
      { page: 'b', dy: 40 },
      { page: 'b', dy: 50 }
    ])
    await h.reply(3)
    expect(h.deltas()[4]).toMatchObject({ page: 'b', dy: 60 })
    h.wheel(70)
    h.leave()
    await h.reply(2)
    await h.reply(4)
    expect(h.deltas()).toHaveLength(5)
  })

  it('keeps a new gesture live when two retired wheels settle out of order', async () => {
    const h = mountBrowser()
    await h.warm()
    h.wheel(10)
    h.wheel(15)
    h.wheel(20)
    h.commands.retireWheels()
    h.wheel(25, 0, 2)
    h.wheel(30, 0, 2)
    h.wheel(35, 0, 2)
    await h.reply(1)
    await h.reply(0)
    expect(h.deltas()).toMatchObject([{ dy: 10 }, { dy: 15 }, { dy: 25 }, { dy: 30 }])
    await h.reply(2)
    expect(h.deltas()[4]).toMatchObject({ dy: 35 })
  })

  it('retires unsent scroll when a tap queues behind typing', async () => {
    const h = mountBrowser()
    await h.warm()
    const typing = h.commands.pageInput.queue([{ text: 'a' }])
    h.wheel(10)
    h.wheel(20, 0, 2)
    const tap = h.commands.sendPointerClick(point, 'left')
    await h.reply(1)
    expect(h.methods()).toEqual(['browser.keyboardInsertText', 'browser.mouseWheel'])
    await h.reply(0)
    await typing
    expect(h.methods()[2]).toBe('browser.mouseClick')
    await h.reply(2)
    await tap
  })

  it('retires pending legacy wheels before a tap and repositions the next wheel', async () => {
    const h = mountBrowser()
    h.wheel(10)
    await h.reply(0, false)
    await h.reply(1, false)
    h.wheel(20)
    h.wheel(30)
    h.wheel(40, 0, 2)
    const tap = h.commands.sendPointerClick({ x: 40, y: 50 }, 'left')
    await h.reply(2, false)
    await h.reply(3, false)
    await tap
    h.wheel(50)
    expect(h.methods()).toEqual([
      'browser.mouseMove',
      'browser.mouseWheel',
      'browser.mouseWheel',
      'browser.mouseClick',
      'browser.mouseMove'
    ])
    await h.reply(4, false)
    expect(h.deltas()).toMatchObject([{ dy: 10 }, { dy: 20 }, { dy: 50 }])
  })

  it('ignores a retired capability probe and keeps click fallback live across blur', async () => {
    const h = mountBrowser()
    h.wheel(10)
    await h.reply(0)
    h.commands.retireWheels()
    await h.reply(1)
    h.wheel(20)
    expect(h.requests[2]?.method).toBe('browser.mouseMove')
    const tap = h.commands.sendPointerClick(point, 'left')
    h.requests[3]!.reject(new Error('unsupported'))
    await flushBridge()
    h.commands.retireWheels()
    await h.reply(2)
    await h.reply(4)
    await h.reply(5)
    await h.reply(6)
    await tap
    expect(h.methods().slice(3)).toEqual([
      'browser.mouseClick',
      'browser.mouseMove',
      'browser.mouseDown',
      'browser.mouseUp'
    ])
  })

  it('does not replay a wheel with unknown delivery', async () => {
    const h = mountBrowser()
    await h.warm()
    h.wheel(30)
    h.wheel(40, 0, 2)
    h.requests[0]!.reject(markRpcDeliveryUnknown(new Error('selector_not_found')))
    await flushBridge()
    expect(h.deltas()).toMatchObject([{ dy: 30 }, { dy: 40 }])
  })
})

describe('sendMobileInsertText expectUrl', () => {
  it('includes expectUrl for absolute URLs and omits it for empty or non-absolute URLs', async () => {
    const client = createFakeRpcClient()
    const page = { worktree: 'id:w', page: 'a' }

    const valid = sendMobileInsertText(client, page, 'hello', undefined, 'https://example.com/form')
    expect(client.requests[0]?.method).toBe('browser.keyboardInsertText')
    expect(client.requests[0]?.args[1]).toEqual({
      ...page,
      text: 'hello',
      expectUrl: 'https://example.com/form'
    })
    client.requests[0]!.resolve(rpcSuccess('0', {}))
    await valid

    const empty = sendMobileInsertText(client, page, 'empty-url', undefined, '')
    expect(client.requests[1]?.args[1]).toEqual({ ...page, text: 'empty-url' })
    expect(Object.hasOwn(Object(client.requests[1]?.args[1]), 'expectUrl')).toBe(false)
    client.requests[1]!.resolve(rpcSuccess('1', {}))
    await empty

    const relative = sendMobileInsertText(client, page, 'host-port', undefined, 'localhost:3000')
    expect(client.requests[2]?.args[1]).toEqual({ ...page, text: 'host-port' })
    expect(Object.hasOwn(Object(client.requests[2]?.args[1]), 'expectUrl')).toBe(false)
    client.requests[2]!.resolve(rpcSuccess('2', {}))
    await relative
  })

  it('forwards expectUrl from pageInput.queue into browser.keyboardInsertText', async () => {
    const h = mountBrowser()
    const pending = h.commands.pageInput.queue([
      { text: 'paste', expectUrl: 'https://example.com/checkout' }
    ])
    expect(h.requests[0]?.method).toBe('browser.keyboardInsertText')
    expect(h.requests[0]?.args[1]).toEqual({
      worktree: 'id:w',
      page: 'a',
      text: 'paste',
      expectUrl: 'https://example.com/checkout'
    })
    await h.reply(0)
    expect(await pending).toBe(true)
  })
})
