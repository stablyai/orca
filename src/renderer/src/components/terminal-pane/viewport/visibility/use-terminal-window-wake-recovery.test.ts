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
  const ptyRecoveryEvents: boolean[] = []
  let nativeShown = true

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'hidden'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only onSystemResumed and isWindowShown are read by wake recovery.
  window.api = {
    ui: {
      isWindowShown: () => Promise.resolve(nativeShown),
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

    // Genuinely minimized window (isWindowShown=false) must NOT override stale visibility or wake recovery.
    nativeShown = false
    systemResumedListeners.forEach((cb) => cb())
    await Promise.resolve()
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(ptyRecoveryEvents).toEqual([])

    // Visible display stuck in stale Chromium hidden state (isWindowShown=true) proves visibility stale,
    // unblocks PTY foreground delivery, notifies snapshot/delivery subscribers, and runs system-resumed wake recovery.
    nativeShown = true
    systemResumedListeners.forEach((cb) => cb())
    await Promise.resolve()
    await Promise.resolve()
    expect(isDocumentVisibilityProvenStale()).toBe(true)
    expect(shouldWritePtyOutputForeground(true)).toBe(true)
    expect(ptyRecoveryEvents).toEqual([true])

    unmount()
    expect(
      getTerminalFreezeBreadcrumbs()
        .slice(before)
        .some((crumb) => crumb.kind === 'wake-recovery:system-resumed')
    ).toBe(true)

    // Authoritative native hide clears stale override and notifies subscribers to re-gate PTY delivery.
    clearDocumentVisibilityProvenStale()
    expect(isDocumentVisibilityProvenStale()).toBe(false)
    expect(shouldWritePtyOutputForeground(true)).toBe(false)
    expect(ptyRecoveryEvents).toEqual([true, false])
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
