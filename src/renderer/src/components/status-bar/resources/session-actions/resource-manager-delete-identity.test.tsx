// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useResourceUsageActions } from './use-resource-usage-actions'
// Loaded up front so waitFor never times the lazy delete chunk's first transform.
import '../../../sidebar/workspace-actions/deletion/delete-worktree-flow'

const ID = 'web::/work/web-feature'
const repo: Repo = {
  id: 'web',
  path: '/src/web',
  displayName: 'web',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

function row(instanceId: string): Worktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delete funnel reads only these row fields.
  return {
    id: ID,
    repoId: 'web',
    path: '/work/web-feature',
    displayName: 'web-feature',
    instanceId,
    isMainWorktree: false
  } as Worktree
}

const removed = vi.fn()

beforeEach(() => {
  removed.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { web: [row('clicked')] },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the funnel reads only this preference.
    settings: { skipDeleteWorktreeConfirm: true } as never,
    removeWorktree: async (target) => {
      removed(target)
      return { ok: true }
    }
  })
})

function clickDelete(): void {
  const { result } = renderHook(() =>
    useResourceUsageActions({
      setCollapsedRepos: () => {},
      setCollapsedWorktrees: () => {},
      setOpen: () => {},
      setActiveView: () => {},
      openModal: () => {},
      openSpacePage: () => {},
      refreshSessions: async () => {},
      removeSession: () => {},
      removeSessions: () => {},
      sessions: [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting a workspace never reads terminal bindings.
      resourceSessionBindings: {} as never,
      workspaceSessionReady: true,
      sessionsRereading: false,
      killConfirm: null,
      setKillConfirm: () => {},
      setKilling: () => {},
      mountedRef: { current: true },
      cancelPopoverBodyFocusFrame: () => {},
      popoverBodyRef: { current: null },
      popoverBodyFocusFrameRef: { current: null }
    })
  )
  act(() => result.current.deleteWorktree(ID))
}

it('deletes the clicked workspace, never one that took over its path before the delete ran', async () => {
  clickDelete()
  await waitFor(() => expect(removed).toHaveBeenCalledTimes(1))

  removed.mockReset()
  clickDelete()
  useAppStore.setState({ worktreesByRepo: { web: [row('replacement')] } })
  await waitFor(() => expect(toast.getHistory()).toHaveLength(1))
  expect(removed).not.toHaveBeenCalled()
})
