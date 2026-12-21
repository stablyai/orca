// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRegularTerminalInputFocus } from '@/components/terminal-pane/input/focus/use-regular-terminal-input-focus'
import { consumePageFocusLossForTerminalIme } from '@/components/terminal-pane/input/focus/regular-terminal-focus-ownership'
import {
  cancelAllPendingTerminalImeInputContextRefocus,
  hasPendingTerminalImeInputContextRefocus,
  isTerminalImeInputContextRefocusPending
} from '@/components/terminal-pane/input/ime/terminal-ime-input-context-refresh'
import type { ManagedPane } from './pane-manager-types'

// Happy DOM has no canvas. Keep the real terminal and disposal path, substituting only its input.
vi.mock('./pane-lifecycle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTerminal: (pane: ManagedPane) => {
    const helper = pane.container.appendChild(document.createElement('textarea'))
    helper.className = 'xterm-helper-textarea'
    pane.terminal.focus = () => helper.focus()
  }
}))
const { PaneManager } = await import('./pane-manager')

afterEach(() => {
  cleanup()
  cancelAllPendingTerminalImeInputContextRefocus()
  consumePageFocusLossForTerminalIme()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('releases the closing split’s IME helper and frame before the next paint', () => {
  vi.stubGlobal('api', { ui: {} })
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const root = document.body.appendChild(document.createElement('div'))
  const manager = new PaneManager(root, { linkOpenHint: () => '' })
  const { unmount } = renderHook(() =>
    useRegularTerminalInputFocus({ containerRef: { current: root } })
  )
  try {
    const pane = manager.createInitialPane({ focus: false })
    const sibling = manager.splitPane(pane.id, 'vertical', { activate: false })
    pane.terminal.focus()
    const helper = pane.container.querySelector('textarea')!
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    expect(isTerminalImeInputContextRefocusPending(helper)).toBe(true)

    manager.closePane(pane.id)
    expect(helper.isConnected).toBe(false)
    expect(sibling?.container.contains(document.activeElement)).toBe(true)
    expect(hasPendingTerminalImeInputContextRefocus()).toBe(false)
    window.dispatchEvent(new Event('blur'))
    unmount()
  } finally {
    manager.destroy()
    root.remove()
  }
  expect(vi.getTimerCount()).toBe(0)
})
