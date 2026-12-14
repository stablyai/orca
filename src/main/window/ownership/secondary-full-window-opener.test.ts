import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const { fakeWindows } = vi.hoisted((): { fakeWindows: FakeWindow[] } => ({ fakeWindows: [] }))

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
    fakeWindows.push(win)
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

function openWithHandler(handleWindowClosing: () => Promise<boolean>) {
  fakeWindows.length = 0
  const bypassCloseKeys = new Set<string>()
  const open = createSecondaryFullWindowOpener({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opener only calls runtime.windowOwnership.handleWindowClosing
    runtime: { windowOwnership: { handleWindowClosing } } as never,
    nativeSettings: null,
    isQuitting: () => false,
    bypassCloseKeys
  })
  open({
    kind: 'workspace',
    windowKey: 'win-sec-1',
    title: 'Workspace',
    showOnReady: false
  })
  return { win: fakeWindows[0]!, bypassCloseKeys }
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
