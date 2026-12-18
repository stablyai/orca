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
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import type { HostSectionRow } from '../../../../shared/sidebar-list/hosts/host-section-rows'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { registerUnmountedWorkspaceCycleShortcutListener } from './unmounted-workspace-cycle-shortcut'

const unmountedRows = vi.hoisted((): HostSectionRow[] => [])

vi.mock('@/components/sidebar/worktree-list/listing/visible-worktrees', async (importOriginal) => {
  const actual = await importOriginal<typeof VisibleWorktreesModule>()
  return {
    ...actual,
    computeUnmountedSidebarRows: () => unmountedRows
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
    unmountedRows.length = 0
    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      activeModal: 'none',
      worktreesByRepo: {
        repo: ['repo::/w-working', 'repo::/w-idle'].map((id) =>
          makeWorktree({ id, repoId: 'repo', hostId: 'local' })
        )
      },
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
    useAppStore.setState(useAppStore.getInitialState(), true)
    setVisibleWorktreeShortcutTargets(null)
  })

  it('advances through both published bot workers while activation is pending', async () => {
    const homeKey = folderWorkspaceKey('fw-ada')
    setVisibleWorktreeShortcutTargets([
      { id: homeKey, executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-working', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-idle', executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])

    dispatchCycleKey('down')
    dispatchCycleKey('down')
    await loadWorktreeActivation()
    expect(useAppStore.getState().activeWorktreeId).toBe('repo::/w-idle')
    expect(useAppStore.getState().worktreeNavHistory).toEqual([
      'local|repo::/w-working',
      'local|repo::/w-idle'
    ])
  })

  it('leaves the sequence to the viewport when both listeners are installed', async () => {
    const homeKey = folderWorkspaceKey('fw-ada')
    setVisibleWorktreeShortcutTargets([
      { id: homeKey, executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo::/w-working', executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])
    const unregister = registerWorktreeViewportKeyboardHandler()
    try {
      dispatchCycleKey('down')
      await loadWorktreeActivation()
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
    } finally {
      unregister()
    }
  })

  it('preserves the active anchor when cycling from Tasks with a closed sidebar', async () => {
    const worktrees = ['repo-a::/w1', 'repo-a::/w2', 'repo-a::/w3'].map((id) =>
      makeWorktree({ id, repoId: 'repo-a', hostId: 'local' })
    )
    for (const worktree of worktrees) {
      unmountedRows.push({
        type: 'item',
        rowKey: worktree.id,
        sectionKey: 'repo-a',
        worktree,
        repo: undefined,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      })
    }
    setVisibleWorktreeShortcutTargets(null)
    useAppStore.setState({
      activeView: 'tasks',
      activeWorkspaceKey: null,
      activeWorktreeId: 'repo-a::/w2',
      worktreesByRepo: { 'repo-a': worktrees }
    })

    dispatchCycleKey('down')
    await loadWorktreeActivation()
    expect(useAppStore.getState().activeWorktreeId).toBe('repo-a::/w3')
  })
})
