// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWebUiNativeWindowApi } from '@/web/preload-api/preferences/web-ui-native-window'
import { withFallback } from '@/web/preload-api/web-fallback-api'

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'

class FakePerformanceObserver {
  static supportedEntryTypes = ['longtask']
  observe(): void {}
  disconnect(): void {}
}

type UiStub = {
  isAccessibilitySupportEnabled?: () => Promise<boolean>
  isScreenReaderAccessibilityActive?: () => Promise<boolean>
  onAccessibilitySupportChanged?: (callback: () => void) => () => void
}

let dispose: (() => void) | undefined

async function loadState(ui: UiStub | undefined) {
  vi.resetModules()
  vi.stubGlobal('navigator', { userAgent: WINDOWS_UA })
  vi.stubGlobal('PerformanceObserver', FakePerformanceObserver)
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  Object.defineProperty(document, 'hasFocus', { value: () => true, configurable: true })
  Object.assign(window, { api: ui ? { ui } : undefined })
  // Each case exercises a fresh module graph because the accessibility state is module-level.
  return import('./chromium-accessibility-state')
}

afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.assign(window, { api: undefined })
})

describe('isUiaBulkTextSuppressed', () => {
  it('stays false on the paired web client, whose preload stubs the screen-reader probe', async () => {
    const webUi = withFallback(createWebUiNativeWindowApi(), ['ui'])
    expect(webUi.isScreenReaderAccessibilityActive).toBeUndefined()
    const state = await loadState(webUi)
    expect(state.isUiaBulkTextSuppressed()).toBe(false)
    dispose = state.subscribeChromiumAccessibility(() => {})
    expect(state.isUiaBulkTextSuppressed()).toBe(false)
  })

  it('suppresses on Windows desktop from the first render, before accessibility is active', async () => {
    let screenReader = false
    let changed: (() => void) | undefined
    let listenerCalls = 0
    const state = await loadState({
      isAccessibilitySupportEnabled: vi.fn(async () => false),
      isScreenReaderAccessibilityActive: vi.fn(async () => screenReader),
      onAccessibilitySupportChanged: vi.fn((callback) => {
        changed = callback
        return () => {}
      })
    })
    expect(state.isUiaBulkTextSuppressed()).toBe(true)
    expect(state.isChromiumAccessibilityActive()).toBe(false)
    dispose = state.subscribeChromiumAccessibility(() => {
      listenerCalls += 1
    })
    expect(changed).toBeTypeOf('function')
    expect(state.isChromiumAccessibilityActive()).toBe(false)
    expect(state.isUiaBulkTextSuppressed()).toBe(true)

    screenReader = true
    changed?.()
    await vi.waitFor(() => expect(state.isUiaBulkTextSuppressed()).toBe(false))
    expect(listenerCalls).toBeGreaterThan(0)
  })

  it('flips back without an event when a screen reader activates while AX is already complete', async () => {
    vi.useFakeTimers()
    let screenReader = false
    let changed: (() => void) | undefined
    const state = await loadState({
      isAccessibilitySupportEnabled: vi.fn(async () => true),
      isScreenReaderAccessibilityActive: vi.fn(async () => screenReader),
      onAccessibilitySupportChanged: vi.fn((callback) => {
        changed = callback
        return () => {}
      })
    })
    dispose = state.subscribeChromiumAccessibility(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(changed).toBeTypeOf('function')
    expect(state.isChromiumAccessibilityActive()).toBe(true)
    expect(state.isUiaBulkTextSuppressed()).toBe(true)

    // Drain both 400 ms and 1,200 ms settle timers while screenReader is still false so this asserts the recurring poll.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(state.isUiaBulkTextSuppressed()).toBe(true)

    screenReader = true
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.isUiaBulkTextSuppressed()).toBe(false)
  })

  it('does not throw when imported without a window', async () => {
    vi.resetModules()
    vi.stubGlobal('window', undefined)
    // The module-loading boundary is the case under test, so no static import can stand in here.
    const state = await import('./chromium-accessibility-state')
    expect(state.isUiaBulkTextSuppressed()).toBe(false)
    expect(() => state.subscribeChromiumAccessibility(() => {})()).not.toThrow()
  })
})
