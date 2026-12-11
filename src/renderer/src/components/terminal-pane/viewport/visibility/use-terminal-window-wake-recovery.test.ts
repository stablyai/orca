// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { getTerminalFreezeBreadcrumbs } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import { useTerminalWindowWakeRecovery } from './use-terminal-window-wake-recovery'

it('retains one wake timing when cleanup cancels its settled frame', () => {
  const manager = new PaneManager(document.createElement('div'), { linkOpenHint: () => '' })
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  try {
    const before = getTerminalFreezeBreadcrumbs().length
    const { unmount } = renderHook(() =>
      useTerminalWindowWakeRecovery({
        isVisible: true,
        isChatViewMode: false,
        managerRef: { current: manager },
        isActiveRef: { current: false },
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
