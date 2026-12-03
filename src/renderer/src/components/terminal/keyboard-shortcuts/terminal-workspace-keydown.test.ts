// @vitest-environment happy-dom

// Cmd+Shift+T must act on the floating workspace while it holds focus, like the panel's other tab shortcuts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'

const WORKSPACE_ID = 'wt-focused'

function controller(reopen: (worktreeId: string) => boolean) {
  return {
    activeWorktreeId: WORKSPACE_ID,
    handleCloseAllFiles: vi.fn(),
    handleNewBrowserTab: vi.fn(),
    handleNewBrowserTabSplitRight: vi.fn(),
    handleNewFile: vi.fn(),
    handleNewSimulatorTab: vi.fn(),
    handleNewTab: vi.fn(),
    keybindings: undefined,
    mobileEmulatorEnabled: false,
    terminalShortcutPolicy: undefined,
    reopenClosedTab: reopen
  }
}

function pressReopen(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key: 'T',
    code: 'KeyT',
    metaKey: true,
    shiftKey: true
  })
  Object.defineProperty(event, 'target', { value: target })
  return event
}

function mountFloatingPanel(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-floating-terminal-panel', '')
  const surface = document.createElement('div')
  surface.setAttribute('data-floating-terminal-shortcut-surface', '')
  panel.appendChild(surface)
  document.body.appendChild(panel)
  return surface
}

afterEach(() => {
  document.body.innerHTML = ''
  useAppStore.setState({ recentlyClosedTabKindsByWorktree: {} })
})

describe('reopen closed tab from the floating workspace', () => {
  it('reopens from the floating workspace stack, not the workspace behind it', () => {
    const reopen = vi.fn(() => true)
    useAppStore.setState({ reopenClosedTab: reopen as never })

    const surface = mountFloatingPanel()
    const event = pressReopen(surface)
    handleTerminalWorkspaceKeyDown(event, controller(reopen) as never, 'darwin')

    expect(reopen).toHaveBeenCalledTimes(1)
    expect(reopen).toHaveBeenCalledWith(FLOATING_TERMINAL_WORKTREE_ID)
    expect(event.defaultPrevented).toBe(true)
  })

  it('keeps reopening the active workspace when the floating panel is not focused', () => {
    const reopen = vi.fn(() => true)
    useAppStore.setState({ reopenClosedTab: reopen as never })

    const event = pressReopen(document.body)
    handleTerminalWorkspaceKeyDown(event, controller(reopen) as never, 'darwin')

    expect(reopen).toHaveBeenCalledTimes(1)
    expect(reopen).toHaveBeenCalledWith(WORKSPACE_ID)
  })
})
