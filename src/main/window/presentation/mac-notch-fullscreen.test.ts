import { EventEmitter } from 'node:events'
import type * as NodeEvents from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockScreen } = vi.hoisted(() => {
  const { EventEmitter: EE } = require('node:events') as typeof NodeEvents
  const emitter = new EE() as EventEmitter & {
    getAllDisplays: () => {
      id: number
      bounds: { x: number; y: number; width: number; height: number }
      scaleFactor: number
    }[]
    getDisplayMatching: (rect: { x: number; y: number; width: number; height: number }) => {
      id: number
      bounds: { x: number; y: number; width: number; height: number }
      scaleFactor: number
    }
  }
  emitter.getAllDisplays = () => []
  emitter.getDisplayMatching = () => ({
    id: 0,
    bounds: { x: 0, y: 0, width: 0, height: 0 },
    scaleFactor: 1
  })
  return { mockScreen: emitter }
})

vi.mock('electron', () => ({
  screen: mockScreen
}))

import {
  enterMacNotchFullScreen,
  exitMacNotchFullScreen,
  getWindowNotchCutout,
  isMacSimpleFullScreen,
  isWindowInAnyFullScreen,
  onWindowSimpleFullScreenChanged,
  setMacNotchFullScreenEnabled,
  setMacNotchProbeExecutorForTests,
  toggleWindowFullScreen
} from './mac-notch-fullscreen'

type DisplayRect = { x: number; y: number; width: number; height: number }

const NOTCH_DISPLAY = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1470, height: 956 },
  scaleFactor: 2
}
const EXTERNAL_DISPLAY = {
  id: 2,
  bounds: { x: 1470, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1
}

function createFakeWindow(
  initialBounds: DisplayRect = { x: 100, y: 100, width: 900, height: 650 }
) {
  const emitter = new EventEmitter()
  let destroyed = false
  let fullScreen = false
  let simpleFullScreen = false
  let bounds = { ...initialBounds }
  let savedBounds = { ...initialBounds }
  const sent: { channel: string; payload: unknown }[] = []
  const callOrder: string[] = []
  let throwOnSimpleEnter = false
  let ignoreSimpleEnter = false

  const win = Object.assign(emitter, {
    webContents: {
      isDestroyed: () => destroyed,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
        callOrder.push(`send:${channel}:${payload === null ? 'null' : JSON.stringify(payload)}`)
      }
    },
    isDestroyed: () => destroyed,
    isFullScreen: () => fullScreen,
    isSimpleFullScreen: () => simpleFullScreen,
    getBounds: () => ({ ...bounds }),
    setBounds: (next: DisplayRect) => {
      bounds = { ...next }
      callOrder.push(`setBounds:${next.width}x${next.height}`)
    },
    setFullScreen: (flag: boolean) => {
      fullScreen = flag
      callOrder.push(`setFullScreen:${flag}`)
    },
    setSimpleFullScreen: (flag: boolean) => {
      callOrder.push(`setSimpleFullScreen:${flag}`)
      if (flag && throwOnSimpleEnter) {
        throw new Error('AppKit denied simple fullscreen')
      }
      if (flag && ignoreSimpleEnter) {
        return
      }
      if (flag) {
        savedBounds = { ...bounds }
        simpleFullScreen = true
        const display = mockScreen.getDisplayMatching(bounds)
        bounds = { ...display.bounds }
      } else {
        simpleFullScreen = false
        bounds = { ...savedBounds }
      }
    },
    destroy: () => {
      destroyed = true
      emitter.emit('closed')
    },
    setThrowOnSimpleEnter: (v: boolean) => {
      throwOnSimpleEnter = v
    },
    setIgnoreSimpleEnter: (v: boolean) => {
      ignoreSimpleEnter = v
    },
    sent,
    callOrder
  })
  return win
}

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('mac-notch-fullscreen', () => {
  beforeEach(() => {
    setPlatform('darwin')
    mockScreen.removeAllListeners()
    mockScreen.getAllDisplays = vi.fn(() => [NOTCH_DISPLAY, EXTERNAL_DISPLAY])
    mockScreen.getDisplayMatching = vi.fn((rect: DisplayRect) =>
      rect.x >= EXTERNAL_DISPLAY.bounds.x ? EXTERNAL_DISPLAY : NOTCH_DISPLAY
    )
    setMacNotchFullScreenEnabled(true)
    setMacNotchProbeExecutorForTests(async () =>
      JSON.stringify([
        { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 645.5, rx: 824.5, rw: 645.5 },
        { id: 2, x: 1470, w: 1920, h: 1080, top: 0, lx: 0, lw: 0, rx: 0, rw: 0 }
      ])
    )
  })

  afterEach(() => {
    setMacNotchFullScreenEnabled(false)
    setMacNotchProbeExecutorForTests(null)
    setPlatform(originalPlatform)
  })

  it('publishes notch cutout before entering simple fullscreen and clears on exit', async () => {
    const win = createFakeWindow()
    const lifecycleEvents: boolean[] = []
    const off = onWindowSimpleFullScreenChanged(win as never, (active) =>
      lifecycleEvents.push(active)
    )

    const result = await enterMacNotchFullScreen(win as never)
    expect(result).toBe('simple')
    expect(isMacSimpleFullScreen(win as never)).toBe(true)
    expect(isWindowInAnyFullScreen(win as never)).toBe(true)
    expect(getWindowNotchCutout(win as never)).toEqual({ left: 641.5, width: 187, height: 32 })
    expect(win.callOrder[0]).toBe(
      'send:window:notch-cutout-changed:{"left":641.5,"width":187,"height":32}'
    )
    expect(win.callOrder[1]).toBe('setSimpleFullScreen:true')
    expect(lifecycleEvents).toEqual([true])

    exitMacNotchFullScreen(win as never)
    expect(isMacSimpleFullScreen(win as never)).toBe(false)
    expect(getWindowNotchCutout(win as never)).toBeNull()
    expect(win.sent.slice(-2)).toEqual([
      { channel: 'window:notch-cutout-changed', payload: null },
      { channel: 'window:fullscreen-changed', payload: false }
    ])
    expect(lifecycleEvents).toEqual([true, false])
    off()
    win.destroy()
  })

  it('uses simple fullscreen with null cutout on a non-notch display', async () => {
    const win = createFakeWindow({ x: 1600, y: 100, width: 1000, height: 700 })

    const result = await enterMacNotchFullScreen(win as never)
    expect(result).toBe('simple')
    expect(getWindowNotchCutout(win as never)).toBeNull()
    expect(win.sent).toEqual([
      { channel: 'window:notch-cutout-changed', payload: null },
      { channel: 'window:fullscreen-changed', payload: true }
    ])
    win.destroy()
  })

  it('falls back to native fullscreen when probe fails, throws, or refuses entry', async () => {
    const probeFailWin = createFakeWindow()
    setMacNotchProbeExecutorForTests(async () => null)
    expect(await enterMacNotchFullScreen(probeFailWin as never)).toBe('fallback-native')
    expect(probeFailWin.isFullScreen()).toBe(true)
    expect(probeFailWin.isSimpleFullScreen()).toBe(false)
    probeFailWin.destroy()

    setMacNotchProbeExecutorForTests(async () =>
      JSON.stringify([
        { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 645.5, rx: 824.5, rw: 645.5 }
      ])
    )
    const throwWin = createFakeWindow()
    throwWin.setThrowOnSimpleEnter(true)
    expect(await enterMacNotchFullScreen(throwWin as never)).toBe('fallback-native')
    expect(throwWin.isFullScreen()).toBe(true)
    throwWin.destroy()

    const ignoredWin = createFakeWindow()
    ignoredWin.setIgnoreSimpleEnter(true)
    expect(await enterMacNotchFullScreen(ignoredWin as never)).toBe('fallback-native')
    expect(ignoredWin.isFullScreen()).toBe(true)
    ignoredWin.destroy()
  })

  it('exits simple fullscreen when the setting is turned off and uses native fullscreen by default', () => {
    const win = createFakeWindow()
    setMacNotchFullScreenEnabled(false)
    toggleWindowFullScreen(win as never, false)
    expect(win.isFullScreen()).toBe(true)
    expect(win.isSimpleFullScreen()).toBe(false)
    win.destroy()
  })

  it('updates cutout on display change and falls back to native fullscreen if display disappears', async () => {
    const win = createFakeWindow()
    await enterMacNotchFullScreen(win as never)
    expect(getWindowNotchCutout(win as never)).toEqual({ left: 641.5, width: 187, height: 32 })

    // Move window to external non-notch display and notify topology change.
    win.setBounds(EXTERNAL_DISPLAY.bounds)
    mockScreen.emit('display-metrics-changed')
    await new Promise((r) => setTimeout(r, 20))
    expect(getWindowNotchCutout(win as never)).toBeNull()

    // Simulate probe failure on next topology change -> safe native fallback.
    setMacNotchProbeExecutorForTests(async () => null)
    mockScreen.emit('display-removed')
    await new Promise((r) => setTimeout(r, 20))
    expect(win.isSimpleFullScreen()).toBe(false)
    expect(win.isFullScreen()).toBe(true)
    win.destroy()
  })

  it('coalesces duplicate topology probes across windows and ignores stale out-of-order results', async () => {
    let probeCalls = 0
    const pending: ((raw: string | null) => void)[] = []
    const notchedJson = JSON.stringify([
      { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 645.5, rx: 824.5, rw: 645.5 }
    ])
    setMacNotchProbeExecutorForTests(async () => {
      probeCalls += 1
      return new Promise((resolve) => pending.push(resolve))
    })

    const w1 = createFakeWindow(NOTCH_DISPLAY.bounds)
    const w2 = createFakeWindow(NOTCH_DISPLAY.bounds)
    const e1 = enterMacNotchFullScreen(w1 as never)
    const e2 = enterMacNotchFullScreen(w2 as never)
    expect(probeCalls).toBe(1)
    pending.shift()?.(notchedJson)
    await Promise.all([e1, e2])

    probeCalls = 0
    mockScreen.getAllDisplays = vi.fn(() => [EXTERNAL_DISPLAY])
    mockScreen.emit('display-removed')
    expect(probeCalls).toBe(1)
    const resolveStale = pending.shift()

    mockScreen.getAllDisplays = vi.fn(() => [NOTCH_DISPLAY, EXTERNAL_DISPLAY])
    mockScreen.emit('display-added')
    expect(probeCalls).toBe(2)
    const resolveLatest = pending.shift()

    resolveLatest?.(
      JSON.stringify([
        { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 645.5, rx: 824.5, rw: 645.5 },
        { id: 2, x: 1470, w: 1920, h: 1080, top: 0, lx: 0, lw: 0, rx: 0, rw: 0 }
      ])
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(w1.isSimpleFullScreen()).toBe(true)
    expect(w2.isSimpleFullScreen()).toBe(true)

    // Stale pre-add snapshot missing display 1 must be ignored.
    resolveStale?.(
      JSON.stringify([{ id: 2, x: 1470, w: 1920, h: 1080, top: 0, lx: 0, lw: 0, rx: 0, rw: 0 }])
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(w1.isSimpleFullScreen()).toBe(true)
    expect(w1.isFullScreen()).toBe(false)
    expect(w2.isSimpleFullScreen()).toBe(true)
    expect(w2.isFullScreen()).toBe(false)
    expect(getWindowNotchCutout(w1 as never)).toEqual({ left: 641.5, width: 187, height: 32 })
    expect(getWindowNotchCutout(w2 as never)).toEqual({ left: 641.5, width: 187, height: 32 })

    w1.destroy()
    w2.destroy()
  })
})
