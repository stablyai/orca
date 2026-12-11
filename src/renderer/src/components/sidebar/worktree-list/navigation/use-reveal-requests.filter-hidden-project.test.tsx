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
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project } from '../../../../../../shared/project/project-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getFilterHiddenProjectRevealWorkspace } from './filter-hidden-project-reveal'
import { useSidebarRevealRequests } from './use-reveal-requests'

function makeRepo(id: string): Repo {
  return { id, path: `/repos/${id}`, displayName: id, badgeColor: '#000000', addedAt: 0 }
}

function makeProject(id: string, sourceRepoIds: string[]): Project {
  return { id, displayName: id, badgeColor: '#000000', sourceRepoIds, createdAt: 0, updatedAt: 0 }
}

const repoMap = new Map([makeRepo('repo-alpha'), makeRepo('repo-beta')].map((r) => [r.id, r]))
const projectGrouping: ProjectGroupingModel = {
  projects: [makeProject('alpha', ['repo-alpha']), makeProject('beta', ['repo-beta'])],
  projectHostSetups: []
}
const alphaWorkspace = makeWorktree('repo-alpha::/tmp/alpha', 'alpha', { repoId: 'repo-alpha' })
const betaWorkspace = makeWorktree('repo-beta::/tmp/beta', 'beta', { repoId: 'repo-beta' })
const allWorkspaces = [alphaWorkspace, betaWorkspace]

describe('getFilterHiddenProjectRevealWorkspace', () => {
  const resolve = (rowKey: string, visibleWorktrees: readonly Worktree[] = [alphaWorkspace]) =>
    getFilterHiddenProjectRevealWorkspace({
      rowKey,
      repoMap,
      projectGrouping,
      visibleWorktrees,
      worktrees: allWorkspaces
    })

  it('maps project and repo header keys to a filter-hidden workspace', () => {
    expect(resolve('project:beta')).toBe(betaWorkspace)
    expect(resolve('repo:repo-beta')).toBe(betaWorkspace)
    expect(resolve('project:beta::setup:repo-beta')).toBe(betaWorkspace)
  })

  it('leaves projects with a visible workspace to the collapsed-ancestor reveal', () => {
    expect(resolve('project:alpha')).toBeNull()
    expect(resolve('project:beta', allWorkspaces)).toBeNull()
  })

  it('finds nothing for unknown projects or projects with only archived workspaces', () => {
    expect(resolve('project:missing')).toBeNull()
    expect(
      getFilterHiddenProjectRevealWorkspace({
        rowKey: 'project:beta',
        repoMap,
        projectGrouping,
        visibleWorktrees: [],
        worktrees: [{ ...betaWorkspace, isArchived: true }]
      })
    ).toBeNull()
  })
})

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
          visibleFolderWorkspaces: [],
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

  it('widens filters for the workspace that exists once the user answers', async () => {
    const replacement = makeWorktree('repo-beta::/tmp/beta-2', 'beta-2', { repoId: 'repo-beta' })
    const { rerender } = renderRevealRequests()
    rerender({ worktrees: [alphaWorkspace, replacement] })

    await act(async () => resolveConfirm(true))

    expect(revealWorkspaceFilters).toHaveBeenCalledWith(replacement)
    expect(revealWorkspaceFilters).not.toHaveBeenCalledWith(betaWorkspace)
  })
})
