// @vitest-environment happy-dom

import { createElement, type ReactNode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogOptions
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { makeWorktree } from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useSidebarRevealRequests } from './use-reveal-requests'
import {
  allWorkspaces,
  alphaWorkspace,
  betaWorkspace,
  projectGrouping,
  repoMap
} from './filter-hidden-project-reveal-test-fixtures'

describe('useSidebarRevealRequests for a filter-hidden project header', () => {
  const initialState = useAppStore.getState()
  let confirm: ReturnType<typeof vi.fn<(options: ConfirmationDialogOptions) => Promise<boolean>>>
  let resolveConfirm: (confirmed: boolean) => void
  const revealWorkspaceFilters = vi.fn<(worktree: Worktree) => void>()

  function wrapper({ children }: { children: ReactNode }) {
    return createElement(ConfirmationDialogContext.Provider, { value: confirm }, children)
  }

  function renderRevealRequests(initialWorktrees: readonly Worktree[] = allWorkspaces) {
    return renderHook(
      ({ worktrees }: { worktrees: readonly Worktree[] }) =>
        useSidebarRevealRequests({
          groupBy: 'repo',
          sectionRows: [],
          visibleWorktrees: [alphaWorkspace],
          botListedWorktreeIdentities: new Set(),
          visibleFolderWorkspacesForRows: [],
          currentSidebarWorktreeId: null,
          currentSidebarExecutionHostId: null,
          worktreeMap: new Map(worktrees.map((worktree) => [worktree.id, worktree])),
          repoMap,
          projectGrouping,
          worktrees,
          folderWorkspaces: [],
          hasFilters: true,
          revealWorkspaceFilters
        }),
      { wrapper, initialProps: { worktrees: initialWorktrees } }
    )
  }

  beforeEach(() => {
    confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        })
    )
    revealWorkspaceFilters.mockReset()
    useAppStore.setState({ sidebarBody: 'workspaces', pendingRevealWorktree: null })
    useAppStore.getState().revealSidebarRow('project:beta', { behavior: 'smooth' })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
  })

  it('offers Adjust & reveal instead of letting the jump fail as missing', async () => {
    renderRevealRequests()

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0].confirmLabel).toBe('Adjust & reveal')
    // Cleared so the pending-reveal retries never reach "Target no longer exists".
    expect(useAppStore.getState().pendingRevealSidebarRow).toBeNull()

    await act(async () => resolveConfirm(true))

    expect(revealWorkspaceFilters).toHaveBeenCalledWith(betaWorkspace)
    expect(useAppStore.getState().pendingRevealSidebarRow?.rowKey).toBe('project:beta')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('keeps the filters when the user declines', async () => {
    renderRevealRequests()

    await act(async () => resolveConfirm(false))

    expect(revealWorkspaceFilters).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingRevealSidebarRow).toBeNull()
  })

  it('leaves a second jump pending while the first dialog is open', () => {
    renderRevealRequests()

    act(() => useAppStore.getState().revealSidebarRow('project:beta', { behavior: 'smooth' }))

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().pendingRevealSidebarRow?.rowKey).toBe('project:beta')
  })

  it('widens filters for the workspace that exists once the user answers', async () => {
    const replacement = makeWorktree('repo-beta::/tmp/beta-2', 'beta-2', { repoId: 'repo-beta' })
    const { rerender } = renderRevealRequests()
    rerender({ worktrees: [alphaWorkspace, replacement] })

    await act(async () => resolveConfirm(true))

    expect(revealWorkspaceFilters).toHaveBeenCalledWith(replacement)
    expect(revealWorkspaceFilters).not.toHaveBeenCalledWith(betaWorkspace)
  })
})
