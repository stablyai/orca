import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { App, BrowserWindow } from 'electron'
import type * as ForegroundActivationPolicy from './foreground-activation-policy'

vi.mock('electron', () => ({
  app: { focus: vi.fn() },
  BaseWindow: class {}
}))

const wslgSession = vi.hoisted(() => ({ value: false }))

vi.mock('./foreground-activation-policy', async (importOriginal) => {
  const actual = await importOriginal<typeof ForegroundActivationPolicy>()
  return { ...actual, isWslgSession: () => wslgSession.value }
})

import { focusExistingMainWindow } from './focus-existing-window'

// Mirrors the production WSLG_REMAP_DELAY_MS / REOPEN_RETRY_DELAY_MS in focus-existing-window.ts.
const WSLG_REMAP_DELAY_MS = 250
const REOPEN_RETRY_DELAY_MS = 300

class FakeWindow extends EventEmitter {
  destroyed = false
  visible = true
  focused = true
  minimized = false
  alwaysOnTop = false
  isDestroyed = (): boolean => this.destroyed
  isVisible = (): boolean => this.visible
  isFocused = (): boolean => this.focused
  isMinimized = (): boolean => this.minimized
  isAlwaysOnTop = (): boolean => this.alwaysOnTop
  restore(): void {
    this.minimized = false
  }
  show(): void {
    this.visible = true
  }
  showInactive(): void {
    this.visible = true
  }
  hide(): void {
    // Real Electron resets both flags here; this is the mechanism the whole fix depends on.
    this.visible = false
    this.focused = false
  }
  focus(): void {
    this.focused = true
  }
  moveTop(): void {}
  setAlwaysOnTop(value: boolean): void {
    this.alwaysOnTop = value
  }
}

function asWindow(window: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focusExistingMainWindow only calls the BrowserWindow members FakeWindow implements
  return window as unknown as BrowserWindow
}

type FocusTimer = (callback: () => void, ms: number) => unknown

function createFakeTimer(): { setTimer: FocusTimer; run: (ms: number) => void } {
  const pending: { callback: () => void; ms: number }[] = []
  const setTimer: FocusTimer = (callback, ms) => {
    const entry = { callback, ms }
    pending.push(entry)
    return entry
  }
  return {
    setTimer,
    run(ms: number) {
      const due = pending.filter((entry) => entry.ms === ms)
      for (const entry of due) {
        pending.splice(pending.indexOf(entry), 1)
        entry.callback()
      }
    }
  }
}

function fakeApp(): Pick<App, 'focus' | 'isReady'> {
  return { focus: vi.fn(), isReady: () => true }
}

describe('focusExistingMainWindow — WSLg remap', () => {
  beforeEach(() => {
    // Default test env sets ORCA_BACKGROUND_LAUNCH=1 (pnpm test must never reveal/focus windows);
    // these tests simulate a real foreground relaunch, so that guard must be lifted explicitly.
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '0')
    wslgSession.value = false
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('remaps the WSLg surface via hide() then show() after the delay', () => {
    wslgSession.value = true
    const window = new FakeWindow()
    const hide = vi.spyOn(window, 'hide')
    const show = vi.spyOn(window, 'show')
    const focus = vi.spyOn(window, 'focus')
    const timer = createFakeTimer()

    focusExistingMainWindow({
      app: fakeApp(),
      getWindow: () => asWindow(window),
      openWindow: () => asWindow(window),
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    // The synchronous reveal runs first; the remap is scheduled, not immediate.
    expect(show).toHaveBeenCalledTimes(1)
    expect(hide).not.toHaveBeenCalled()

    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalledTimes(2)
    expect(focus).toHaveBeenCalledTimes(2)
    expect(hide.mock.invocationCallOrder[0]).toBeLessThan(show.mock.invocationCallOrder[1])
  })

  it('remaps even when Electron still reports the window focused and visible', () => {
    // Regression guard: a dropped WSLg surface leaves Electron reporting visible=true
    // focused=true for a window X11 has unmapped. A guard like `if (window.isFocused()) return`
    // inside the remap would skip it in exactly this case — the one it exists for.
    wslgSession.value = true
    const window = new FakeWindow()
    window.visible = true
    window.focused = true
    const hide = vi.spyOn(window, 'hide')
    const timer = createFakeTimer()

    focusExistingMainWindow({
      app: fakeApp(),
      getWindow: () => asWindow(window),
      openWindow: () => asWindow(window),
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).toHaveBeenCalledTimes(1)
  })

  it('does not remap on Linux outside WSLg', () => {
    wslgSession.value = false
    const window = new FakeWindow()
    const hide = vi.spyOn(window, 'hide')
    const timer = createFakeTimer()

    focusExistingMainWindow({
      app: fakeApp(),
      getWindow: () => asWindow(window),
      openWindow: () => asWindow(window),
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).not.toHaveBeenCalled()
  })

  it('never remaps a WSLg window during a background launch', () => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '1')
    wslgSession.value = true
    const window = new FakeWindow()
    const hide = vi.spyOn(window, 'hide')
    const timer = createFakeTimer()

    focusExistingMainWindow({
      app: fakeApp(),
      getWindow: () => asWindow(window),
      openWindow: () => asWindow(window),
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).not.toHaveBeenCalled()
  })

  it('does not remap a window destroyed before the delay elapses', () => {
    wslgSession.value = true
    const window = new FakeWindow()
    const hide = vi.spyOn(window, 'hide')
    const timer = createFakeTimer()

    focusExistingMainWindow({
      app: fakeApp(),
      getWindow: () => asWindow(window),
      openWindow: () => asWindow(window),
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    window.destroyed = true
    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).not.toHaveBeenCalled()
  })

  it('remaps via the reopen-retry path when a window is adopted mid-retry', () => {
    wslgSession.value = true
    const window = new FakeWindow()
    const hide = vi.spyOn(window, 'hide')
    const show = vi.spyOn(window, 'show')
    const timer = createFakeTimer()
    let getWindowCalls = 0
    const getWindow = (): BrowserWindow | null => {
      getWindowCalls += 1
      // First call (no window yet) drives openWindow to fail; by the retry, one exists.
      return getWindowCalls === 1 ? null : asWindow(window)
    }
    const openWindow = (): BrowserWindow => {
      throw new Error('window busy')
    }

    const result = focusExistingMainWindow({
      app: fakeApp(),
      getWindow,
      openWindow,
      platform: 'linux',
      setTimeout: timer.setTimer
    })

    expect(result).toBe('pending')
    expect(hide).not.toHaveBeenCalled()

    timer.run(REOPEN_RETRY_DELAY_MS)
    timer.run(WSLG_REMAP_DELAY_MS)

    expect(hide).toHaveBeenCalledTimes(1)
    expect(show.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})
