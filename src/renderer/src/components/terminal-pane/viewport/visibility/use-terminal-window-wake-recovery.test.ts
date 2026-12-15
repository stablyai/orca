// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { getTerminalFreezeBreadcrumbs } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import { shouldWritePtyOutputForeground } from '../../pty-connection/output/foreground-output-visibility'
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
  let deferredQuery: ((shown: boolean) => void) | null = null

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibilityState
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only wake and native shown IPC hooks are read by wake recovery.
  window.api = {
    ui: {
      isWindowShown: () =>
        deferredQuery
          ? new Promise<boolean>((resolve) => {
              deferredQuery = resolve
            })
          : Promise.resolve(nativeShown),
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

    // Finding #4: Stale shown=true reply resolving after visible->hidden visibilitychange must NOT re-latch stale proof.
    visibilityState = 'hidden'
    let resolveStaleQuery: ((shown: boolean) => void) | null = null
    deferredQuery = (shown) => {
      resolveStaleQuery?.(shown)
    }
    // Start a wake query while hidden, then fire a genuine visibilitychange before it resolves.
    const pendingResolvers: ((shown: boolean) => void)[] = []
    window.api.ui.isWindowShown = () =>
      new Promise<boolean>((resolve) => {
        pendingResolvers.push(resolve)
      })
    systemResumedListeners.forEach((cb) => cb())
    document.dispatchEvent(new Event('visibilitychange'))
    pendingResolvers.forEach((resolve) => resolve(true))
    await Promise.resolve()
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    resolveStaleQuery = null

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
