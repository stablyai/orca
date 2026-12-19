import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mockHost = vi.hoisted(
  (): {
    fakeWindows: FakeWindow[]
    allWindows: BrowserWindow[]
    getAllWindowsCalls: number
    quitCalls: number
    mainProcessState: {
      isServeMode: boolean
      hasOpenedMainWindow: boolean
    }
  } => ({
    fakeWindows: [],
    allWindows: [],
    getAllWindowsCalls: 0,
    quitCalls: 0,
    mainProcessState: {
      isServeMode: false,
      hasOpenedMainWindow: true
    }
  })
)

vi.mock('electron', () => ({
  app: {
    quit: () => {
      mockHost.quitCalls += 1
    }
  },
  ipcMain: {
    on: () => {},
    removeListener: () => {}
  },
  BrowserWindow: {
    getAllWindows: () => {
      mockHost.getAllWindowsCalls += 1
      return mockHost.allWindows
    }
  }
}))

vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: mockHost.mainProcessState
}))

class FakeWebContents extends EventEmitter {
  destroyed = false
  sent: { channel: string; payload: unknown }[] = []
  isDestroyed = (): boolean => this.destroyed
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  destroyCalls = 0
  isDestroyed = (): boolean => this.destroyed
  getNormalBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  getBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  destroy = (): void => {
    this.destroyCalls += 1
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
  }
}

function asBrowserWindow(win: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeWindow
  return win as unknown as BrowserWindow
}

vi.mock('../app-window-factory', () => ({
  openAppWindow: () => {
    const win = new FakeWindow()
    mockHost.fakeWindows.push(win)
    return asBrowserWindow(win)
  }
}))

vi.mock('../app-window-registry', () => ({
  appWindowByKey: () => null,
  focusedFullWindow: () => null
}))

vi.mock('../window-list/app-window-list-coordinator', () => ({
  appWindowList: {
    ui: {
      get: () => undefined,
      seed: () => {}
    }
  }
}))

vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))

import { createSecondaryFullWindowOpener } from './secondary-full-window-opener'

const originalPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  mockHost.mainProcessState.isServeMode = false
  mockHost.mainProcessState.hasOpenedMainWindow = true
  mockHost.allWindows = []
  mockHost.getAllWindowsCalls = 0
  mockHost.quitCalls = 0
})

function openWithHandler(
  handleWindowClosing: () => Promise<boolean>,
  options?: { otherOpenWindows?: number; isQuitting?: () => boolean }
) {
  mockHost.fakeWindows.length = 0
  mockHost.getAllWindowsCalls = 0
  mockHost.quitCalls = 0
  const bypassCloseKeys = new Set<string>()
  const open = createSecondaryFullWindowOpener({
    handleWindowClosing,
    nativeSettings: null,
    isQuitting: options?.isQuitting ?? (() => false),
    bypassCloseKeys
  })
  open({
    kind: 'workspace',
    windowKey: 'win-sec-1',
    title: 'Workspace',
    showOnReady: false
  })
  const win = mockHost.fakeWindows[0]!
  const others = Array.from({ length: options?.otherOpenWindows ?? 1 }, () => new FakeWindow())
  mockHost.allWindows = [asBrowserWindow(win), ...others.map(asBrowserWindow)]
  return { win, others, bypassCloseKeys }
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

function triggerClose(win: FakeWindow): { defaultPrevented: boolean } {
  const event = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    }
  }
  win.emit('close', event)
  return event
}

describe('secondary full window close transfer guard', () => {
  it('keeps the source window open when handleWindowClosing reports transfer failure', async () => {
    let resolveClosing!: (transferred: boolean) => void
    const { win } = openWithHandler(
      () =>
        new Promise<boolean>((resolve) => {
          resolveClosing = resolve
        })
    )

    const closeEvent = triggerClose(win)
    expect(closeEvent.defaultPrevented).toBe(true)

    resolveClosing(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(win.destroyCalls).toBe(0)
    expect(win.isDestroyed()).toBe(false)
  })

  it('keeps the source window open and reports failure when handleWindowClosing rejects', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { win } = openWithHandler(() => Promise.reject(new Error('transfer crashed')))

      triggerClose(win)
      await Promise.resolve()
      await Promise.resolve()

      expect(win.destroyCalls).toBe(0)
      expect(win.isDestroyed()).toBe(false)
      expect(win.webContents.sent.some((msg) => msg.channel === 'ownership:moveFailed')).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('destroys the source window only after handleWindowClosing confirms the transfer', async () => {
    const { win } = openWithHandler(() => Promise.resolve(true))

    triggerClose(win)
    await Promise.resolve()
    await Promise.resolve()

    expect(win.destroyCalls).toBe(1)
    expect(win.isDestroyed()).toBe(true)
  })
})

describe('last pop-out close quit transition', () => {
  it('calls BrowserWindow.getAllWindows once per pop-out close with 10 and 100 other windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })

    const measureClose = async (otherOpenWindows: number) => {
      let transferCalls = 0
      const { win } = openWithHandler(
        async () => {
          transferCalls += 1
          return false
        },
        { otherOpenWindows }
      )

      triggerClose(win)
      await nextTick()

      return {
        getAllWindowsCalls: mockHost.getAllWindowsCalls,
        quitCalls: mockHost.quitCalls,
        transferCalls
      }
    }

    expect(await measureClose(10)).toEqual({
      getAllWindowsCalls: 1,
      quitCalls: 0,
      transferCalls: 1
    })
    expect(await measureClose(100)).toEqual({
      getAllWindowsCalls: 1,
      quitCalls: 0,
      transferCalls: 1
    })
  })

  it('triggers one app.quit() on rapid double-close of the last pop-out and ignores destroyed windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let transferCalls = 0
    let quitting = false
    const { win, others } = openWithHandler(
      async () => {
        transferCalls += 1
        return false
      },
      { otherOpenWindows: 2, isQuitting: () => quitting }
    )
    for (const other of others) {
      other.destroyed = true
    }

    expect(triggerClose(win).defaultPrevented).toBe(true)
    expect(triggerClose(win).defaultPrevented).toBe(true)
    expect(mockHost.quitCalls).toBe(0)

    await nextTick()
    expect(mockHost.quitCalls).toBe(1)
    expect(transferCalls).toBe(0)

    // After a vetoed quit, closing again triggers another app.quit().
    triggerClose(win)
    await nextTick()
    expect(mockHost.quitCalls).toBe(2)

    // If a quit starts elsewhere before the tick fires, no extra app.quit() runs.
    triggerClose(win)
    quitting = true
    await nextTick()
    expect(mockHost.quitCalls).toBe(2)
  })

  it('keeps ordinary close transfer on macOS, in serve mode, and before main opens', async () => {
    const scenarios = [
      () => {
        Object.defineProperty(process, 'platform', { value: 'darwin' })
      },
      () => {
        Object.defineProperty(process, 'platform', { value: 'linux' })
        mockHost.mainProcessState.isServeMode = true
      },
      () => {
        Object.defineProperty(process, 'platform', { value: 'linux' })
        mockHost.mainProcessState.isServeMode = false
        mockHost.mainProcessState.hasOpenedMainWindow = false
      }
    ]

    for (const applyScenario of scenarios) {
      applyScenario()
      let transferCalls = 0
      const { win } = openWithHandler(
        async () => {
          transferCalls += 1
          return false
        },
        { otherOpenWindows: 0 }
      )
      triggerClose(win)
      await nextTick()
      expect(mockHost.quitCalls).toBe(0)
      expect(transferCalls).toBe(1)
    }
  })
})
