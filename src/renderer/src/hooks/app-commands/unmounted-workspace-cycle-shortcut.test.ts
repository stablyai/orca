// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  registerWorktreeViewportKeyboardHandler,
  setVisibleWorktreeShortcutTargets
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { registerUnmountedWorkspaceCycleShortcutListener } from './unmounted-workspace-cycle-shortcut'

const { activateSpy, focusWindowSpy } = vi.hoisted(() => ({
  activateSpy: vi.fn(),
  focusWindowSpy: vi.fn()
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: activateSpy
}))

vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowOwnershipClient>()
  return {
    ...actual,
    focusWindowByKey: focusWindowSpy
  }
})

function dispatchCycleKey(direction: 'up' | 'down'): KeyboardEvent {
  const key = direction === 'up' ? 'ArrowUp' : 'ArrowDown'
  const isDarwin = getShortcutPlatform() === 'darwin'
  const event = new KeyboardEvent('keydown', {
    key,
    code: key,
    metaKey: isDarwin,
    ctrlKey: !isDarwin,
    shiftKey: true,
    bubbles: true,
    cancelable: true
  })
  window.dispatchEvent(event)
  return event
}

describe('unmounted-workspace-cycle-shortcut (renderer#4)', () => {
  let stopListener = (): void => {}

  beforeEach(() => {
    activateSpy.mockReset()
    focusWindowSpy.mockReset()
    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      activeModal: 'none',
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey('fw-ada'),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreeNavHistory: [],
      worktreeNavHistoryIndex: -1
    })
    installAppKeyboardRouter()
    stopListener = registerUnmountedWorkspaceCycleShortcutListener()
  })

  afterEach(() => {
    stopListener()
    setVisibleWorktreeShortcutTargets(null)
  })

  it('cycles published bot-window shortcut targets when no worktree viewport handler is mounted', () => {
    const homeKey = folderWorkspaceKey('fw-ada')
    setVisibleWorktreeShortcutTargets([
      { id: homeKey, executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-working', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-idle', executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])

    const downEvent = dispatchCycleKey('down')
    expect(downEvent.defaultPrevented).toBe(true)
    expect(activateSpy).toHaveBeenLastCalledWith('repo::/w-working', {
      navigationIntent: 'user-open',
      revealInSidebar: false,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    // Wrap upward from the home workspace to the last published worker target.
    const upEvent = dispatchCycleKey('up')
    expect(upEvent.defaultPrevented).toBe(true)
    expect(activateSpy).toHaveBeenLastCalledWith('repo::/w-idle', {
      navigationIntent: 'user-open',
      revealInSidebar: false,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  it('yields when a worktree viewport keyboard handler is mounted', () => {
    const homeKey = folderWorkspaceKey('fw-ada')
    setVisibleWorktreeShortcutTargets([
      { id: homeKey, executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-working', executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])
    const unregister = registerWorktreeViewportKeyboardHandler()
    try {
      const event = dispatchCycleKey('down')
      expect(event.defaultPrevented).toBe(false)
      expect(activateSpy).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })
})
