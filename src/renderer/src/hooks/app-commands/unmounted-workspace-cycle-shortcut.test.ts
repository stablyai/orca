// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  registerWorktreeViewportKeyboardHandler,
  setVisibleWorktreeShortcutTargets
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import type * as VisibleWorktreesModule from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { HostSectionRow } from '../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../shared/worktree/types'
import { registerUnmountedWorkspaceCycleShortcutListener } from './unmounted-workspace-cycle-shortcut'

const { activateSpy, focusWindowSpy, unmountedRows } = vi.hoisted(() => {
  const rows: HostSectionRow[] = []
  return {
    activateSpy: vi.fn(),
    focusWindowSpy: vi.fn(),
    unmountedRows: rows
  }
})

vi.mock('@/components/sidebar/worktree-list/listing/visible-worktrees', async (importOriginal) => {
  const actual = await importOriginal<typeof VisibleWorktreesModule>()
  return {
    ...actual,
    computeUnmountedSidebarRows: () => unmountedRows
  }
})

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
    unmountedRows.length = 0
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

  it('preserves activeWorktreeId anchor on non-bot closed-sidebar navigation while on Tasks/Activity', () => {
    const makeRow = (id: string): HostSectionRow => {
      const worktree: Worktree = {
        id,
        repoId: 'repo-a',
        hostId: LOCAL_EXECUTION_HOST_ID,
        path: id.split('::')[1] ?? '/work',
        head: 'abc',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: false,
        displayName: id,
        comment: '',
        linkedIssue: null,
        linkedLinearIssue: null,
        linkedPR: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0
      }
      return {
        type: 'item',
        rowKey: id,
        sectionKey: 'repo-a',
        worktree,
        repo: undefined,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      }
    }
    unmountedRows.push(makeRow('repo-a::/w1'), makeRow('repo-a::/w2'), makeRow('repo-a::/w3'))
    setVisibleWorktreeShortcutTargets(null)
    useAppStore.setState({
      activeView: 'tasks',
      activeWorkspaceKey: null,
      activeWorktreeId: 'repo-a::/w2',
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreeNavHistory: [],
      worktreeNavHistoryIndex: -1
    })

    const downEvent = dispatchCycleKey('down')
    expect(downEvent.defaultPrevented).toBe(true)
    expect(activateSpy).toHaveBeenLastCalledWith('repo-a::/w3', {
      navigationIntent: 'user-open',
      revealInSidebar: false,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
})
