// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { getTerminalFreezeBreadcrumbs } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import { shouldWritePtyOutputForeground } from '../../pty-connection/output/foreground-output-visibility'
import { getWindowParkVisible } from '@/lib/window-activity/window-park-visibility'
import {
  clearDocumentVisibilityProvenStale,
  isDocumentVisibilityProvenStale,
  registerStaleDocumentVisibilityRecovery
} from './stale-document-visibility'
import { useTerminalWindowWakeRecovery } from './use-terminal-window-wake-recovery'

it('retains one wake timing when cleanup cancels its settled frame', () => {
  const manager = new PaneManager(document.createElement('div'), { linkOpenHint: () => '' })
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  try {
    const before = getTerminalFreezeBreadcrumbs().length
    const { unmount } = renderHook(() =>
      useTerminalWindowWakeRecovery({
        isVisible: true,
        managerRef: { current: manager },
        isVisibleRef: { current: true }
      })
    )
    window.dispatchEvent(new Event('focus'))
    expect(getTerminalFreezeBreadcrumbs()).toHaveLength(before)
    unmount()
    vi.advanceTimersToNextFrame()
    expect(getTerminalFreezeBreadcrumbs().slice(before)).toMatchObject([
      {
        kind: 'wake-recovery:focus',
        detail: {
          source: 'focus',
          immediateMs: expect.any(Number),
          settledMs: null,
          clearGlyphAtlases: false
        }
      }
    ])
  } finally {
    manager.destroy()
    vi.useRealTimers()
  }
})

it('shares verified native wake visibility with stale-visibility subscribers, PTY foreground gating, and viewport recovery when Chromium stays hidden', async () => {
  const manager = new PaneManager(document.createElement('div'), { linkOpenHint: () => '' })
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  const origApi = window.api
  const systemResumedListeners = new Set<() => void>()
  const shownListeners = new Set<(shown: boolean) => void>()
  const ptyRecoveryEvents: boolean[] = []
  let visibilityState: DocumentVisibilityState = 'hidden'
  let nativeShown = true

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibilityState
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only wake and native shown IPC hooks are read by wake recovery.
  window.api = {
    ui: {
      isWindowShown: () => Promise.resolve(nativeShown),
      onWindowShownChanged: (cb: (shown: boolean) => void) => {
        shownListeners.add(cb)
        return () => shownListeners.delete(cb)
      },
      onSystemResumed: (cb: () => void) => {
        systemResumedListeners.add(cb)
        return () => systemResumedListeners.delete(cb)
      }
    }
  } as unknown as typeof window.api

  const unsubPty = registerStaleDocumentVisibilityRecovery(() => {
    ptyRecoveryEvents.push(shouldWritePtyOutputForeground(true))
  })
  try {
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    const before = getTerminalFreezeBreadcrumbs().length
    const { unmount } = renderHook(() =>
      useTerminalWindowWakeRecovery({
        isVisible: true,
        managerRef: { current: manager },
        isVisibleRef: { current: true }
      })
    )

    // Finding #1: DOM-only wake while minimized (isWindowShown=false) keeps PTY gated, then unfocused native restore
    // while Chromium stays hidden immediately unblocks PTY delivery & runs wake recovery.
    nativeShown = false
    systemResumedListeners.forEach((cb) => cb())
    await Promise.resolve()
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)

    shownListeners.forEach((cb) => cb(true))
    expect(isDocumentVisibilityProvenStale()).toBe(true)
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    expect(ptyRecoveryEvents).toEqual([true])

    // Minimizing after wake immediately re-gates PTY delivery even with zero WebGL canvases.
    shownListeners.forEach((cb) => cb(false))
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(ptyRecoveryEvents).toEqual([true, false])

    // Finding #3: Native minimize while Chromium stays 'visible' notifies subscribers and gates PTY delivery.
    visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    shownListeners.forEach((cb) => cb(true))
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    shownListeners.forEach((cb) => cb(false))
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    shownListeners.forEach((cb) => cb(true))
    expect(shouldWritePtyOutputForeground(true)).toBe(true)

    visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    ptyRecoveryEvents.length = 0
    window.api.ui.isWindowShown = () => Promise.reject(new Error('unavailable'))
    systemResumedListeners.forEach((cb) => cb())
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    await Promise.resolve()
    shownListeners.forEach((cb) => cb(true))
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(ptyRecoveryEvents).toEqual([])

    const pendingResolvers: ((shown: boolean) => void)[] = []
    window.api.ui.isWindowShown = () =>
      new Promise<boolean>((resolve) => {
        pendingResolvers.push(resolve)
      })
    systemResumedListeners.forEach((cb) => cb())
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    document.dispatchEvent(new Event('keydown'))
    expect(ptyRecoveryEvents).toEqual([true])
    pendingResolvers.shift()?.(true)
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(true)

    // A genuine visibility transition invalidates a stale native reply.
    document.dispatchEvent(new Event('visibilitychange'))
    systemResumedListeners.forEach((cb) => cb())
    document.dispatchEvent(new Event('visibilitychange'))
    pendingResolvers.forEach((resolve) => resolve(true))
    await Promise.resolve()
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)

    unmount()
    expect(
      getTerminalFreezeBreadcrumbs()
        .slice(before)
        .some((crumb) => crumb.kind === 'wake-recovery:system-resumed')
    ).toBe(true)
  } finally {
    unsubPty()
    clearDocumentVisibilityProvenStale()
    if (origVisibility) {
      Object.defineProperty(document, 'visibilityState', origVisibility)
    } else {
      Reflect.deleteProperty(document, 'visibilityState')
    }
    window.api = origApi
    manager.destroy()
  }
})

it('remembers user-proven staleness across native hide/unfocused show and focus-before-show without atlas reset, and deduplicates visible resume & hides before settle', async () => {
  const manager = new PaneManager(document.createElement('div'), { linkOpenHint: () => '' })
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  const origApi = window.api
  const systemResumedListeners = new Set<() => void>()
  const shownListeners = new Set<(shown: boolean) => void>()
  const pendingQueries: ((shown: boolean) => void)[] = []
  let visibilityState: DocumentVisibilityState = 'hidden'
  const reassertPty = vi.fn()
  const ptyBindings = new Map([
    [1, { dispose: vi.fn(), reassertPtySizeAfterWindowWake: reassertPty }]
  ])

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibilityState
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only wake and native shown IPC hooks are read by wake recovery.
  window.api = {
    ui: {
      isWindowShown: () =>
        new Promise<boolean>((resolve) => {
          pendingQueries.push(resolve)
        }),
      onWindowShownChanged: (cb: (shown: boolean) => void) => {
        shownListeners.add(cb)
        return () => shownListeners.delete(cb)
      },
      onSystemResumed: (cb: () => void) => {
        systemResumedListeners.add(cb)
        return () => systemResumedListeners.delete(cb)
      }
    }
  } as unknown as typeof window.api

  vi.useFakeTimers({
    toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout']
  })
  const { unmount } = renderHook(() =>
    useTerminalWindowWakeRecovery({
      isVisible: true,
      managerRef: { current: manager },
      isVisibleRef: { current: true },
      panePtyBindingsRef: { current: ptyBindings }
    })
  )
  try {
    // Finding #4: keydown proves staleness while Chromium stays hidden; native hide gates it; unfocused native show reinstates WITHOUT atlas reset.
    const before = getTerminalFreezeBreadcrumbs().length
    const atlasSweeps = () =>
      getTerminalFreezeBreadcrumbs()
        .slice(before)
        .filter((event) => event.kind === 'webgl-atlas-reset')
        .reduce((sum, event) => sum + (event.repeats ?? 1), 0)
    document.dispatchEvent(new Event('keydown'))
    expect(isDocumentVisibilityProvenStale()).toBe(true)
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    expect(getWindowParkVisible()).toBe(true)
    vi.advanceTimersToNextFrame()
    expect(reassertPty).toHaveBeenCalledTimes(1)

    shownListeners.forEach((cb) => cb(false))
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(getWindowParkVisible()).toBe(false)

    reassertPty.mockClear()
    shownListeners.forEach((cb) => cb(true))
    vi.advanceTimersToNextFrame()
    expect(isDocumentVisibilityProvenStale()).toBe(true)
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    expect(getWindowParkVisible()).toBe(true)
    expect(reassertPty).toHaveBeenCalledTimes(1)
    expect(atlasSweeps()).toBe(0)
    expect(getTerminalFreezeBreadcrumbs().at(-1)).toMatchObject({
      kind: 'wake-recovery:visibilitychange',
      detail: { clearGlyphAtlases: false }
    })

    // Genuine visibilitychange clears user-proven staleness; focus arriving BEFORE show IPC stays gated until show IPC confirms true.
    document.dispatchEvent(new Event('visibilitychange'))
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    shownListeners.forEach((cb) => cb(false))
    reassertPty.mockClear()
    window.dispatchEvent(new Event('focus'))
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(reassertPty).not.toHaveBeenCalled()
    shownListeners.forEach((cb) => cb(true))
    expect(isDocumentVisibilityProvenStale()).toBe(true)
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    vi.advanceTimersToNextFrame()
    expect(reassertPty).toHaveBeenCalledTimes(1)
    expect(atlasSweeps()).toBe(0)

    // Two groups share both global sweeps even when focus queued a light pass first.
    visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersToNextFrame()
    reassertPty.mockClear()
    const sibling = new PaneManager(document.createElement('div'), { linkOpenHint: () => '' })
    const second = renderHook(() =>
      useTerminalWindowWakeRecovery({
        isVisible: true,
        managerRef: { current: sibling },
        isVisibleRef: { current: true }
      })
    )
    try {
      window.dispatchEvent(new Event('focus'))
      systemResumedListeners.forEach((cb) => cb())
      expect(atlasSweeps()).toBe(1)
      vi.advanceTimersToNextFrame()
      expect(atlasSweeps()).toBe(2)
    } finally {
      second.unmount()
      sibling.destroy()
    }
    pendingQueries.splice(0).forEach((resolve) => resolve(true))
    await Promise.resolve()
    await Promise.resolve()
    vi.advanceTimersToNextFrame()
    expect(atlasSweeps()).toBe(2)
    expect(reassertPty).toHaveBeenCalledTimes(1)

    // Finding #7: hiding natively BEFORE settle cancels the settled pass & PTY reassertion.
    reassertPty.mockClear()
    systemResumedListeners.forEach((cb) => cb())
    expect(atlasSweeps()).toBe(3)
    shownListeners.forEach((cb) => cb(false))
    vi.advanceTimersToNextFrame()
    expect(atlasSweeps()).toBe(3)
    expect(reassertPty).not.toHaveBeenCalled()

    // A native hide gates the pending generation even when Chromium reveals first.
    visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    systemResumedListeners.forEach((cb) => cb())
    visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    pendingQueries.shift()?.(true)
    await Promise.resolve()
    vi.advanceTimersByTime(500)
    expect(atlasSweeps()).toBe(3)
    expect(reassertPty).not.toHaveBeenCalled()
    shownListeners.forEach((cb) => cb(true))
    vi.advanceTimersByTime(500)
    expect(atlasSweeps()).toBe(5)
    expect(reassertPty).toHaveBeenCalledTimes(1)

    // When native visibility permits, a genuine reveal consumes the wake and ignores the late reply.
    visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    systemResumedListeners.forEach((cb) => cb())
    visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(atlasSweeps()).toBe(6)
    pendingQueries.shift()?.(false)
    await Promise.resolve()
    vi.advanceTimersByTime(500)
    expect(atlasSweeps()).toBe(7)
    expect(reassertPty).toHaveBeenCalledTimes(2)

    visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    const frames: FrameRequestCallback[] = []
    const raf = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation((cb) => frames.push(cb))
    try {
      systemResumedListeners.forEach((cb) => cb())
      pendingQueries.shift()?.(true)
      await Promise.resolve()
      expect(atlasSweeps()).toBe(8)
      vi.advanceTimersByTime(500)
      frames.splice(0).forEach((frame) => frame(performance.now()))
      expect(atlasSweeps()).toBe(9)
      expect(reassertPty).toHaveBeenCalledTimes(3)
    } finally {
      raf.mockRestore()
    }
  } finally {
    unmount()
    clearDocumentVisibilityProvenStale()
    vi.useRealTimers()
    if (origVisibility) {
      Object.defineProperty(document, 'visibilityState', origVisibility)
    } else {
      Reflect.deleteProperty(document, 'visibilityState')
    }
    window.api = origApi
    manager.destroy()
  }
})
