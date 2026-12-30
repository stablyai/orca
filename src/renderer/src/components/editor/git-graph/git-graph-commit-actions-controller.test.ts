// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import * as commitSupport from '@/runtime/source-control/git/git-commit-actions-capability'
import * as commitActions from '@/runtime/source-control/git/runtime-git-commit-actions-client'
import type { Repo } from '#shared/repository/repo-types'
import type { GitHistoryItem, GitHistoryResult } from '#shared/git/history/git-history-types'
import { gitGraphHistoryForTab } from './git-graph-tab-controllers'
import { disposeRegisteredGitGraphHistory } from './git-graph-disposer-registry'

const { getHistory, getStatus } = vi.hoisted(() => ({
  getHistory: vi.fn(),
  getStatus: vi.fn()
}))

vi.mock('@/runtime/source-control/git/runtime-git-status-client', async (original) => ({
  ...(await original<object>()),
  getRuntimeGitHistory: getHistory,
  getRuntimeGitStatus: getStatus
}))

const workspaceId = 'r::/repo'
const repo: Repo = {
  id: 'r',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '',
  addedAt: 0,
  executionHostId: 'local'
}
const worktree = makeWorktree({
  id: workspaceId,
  repoId: 'r',
  path: '/repo',
  branch: 'refs/heads/main',
  hostId: 'local',
  head: 'head-0',
  isMainWorktree: true,
  displayName: 'repo'
})

const makeItem = (id: string): GitHistoryItem => ({
  id,
  subject: id,
  message: id,
  parentIds: []
})

const allItems = Array.from({ length: 105 }, (_, index) => makeItem(`commit-${index + 1}`))
const initial = useAppStore.getState()
let detach: (() => void) | undefined

function pageResult(items: GitHistoryItem[], skip: number, limit: number): GitHistoryResult {
  const slice = items.slice(skip, skip + limit)
  return {
    items: slice,
    hasMore: skip + slice.length < items.length,
    hasIncomingChanges: false,
    hasOutgoingChanges: false,
    limit,
    skip
  }
}

beforeEach(() => {
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { r: [worktree] },
    activeWorktreeId: workspaceId,
    activeWorkspaceExecutionHostId: 'local',
    gitGraphFiltersByWorktree: { [workspaceId]: 'head' },
    gitConflictOperationByWorktree: {}
  })
  getStatus.mockReset().mockResolvedValue({
    entries: [],
    conflictOperation: 'unknown',
    upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
  })
  getHistory.mockReset().mockImplementation((_context, options) => {
    const items = options?.refs === 'all' ? allItems : [makeItem('head-0')]
    return Promise.resolve(pageResult(items, options?.skip ?? 0, options?.limit ?? 50))
  })
  vi.spyOn(commitSupport, 'gitCommitActionsSupported').mockResolvedValue(true)
})

afterEach(() => {
  detach?.()
  detach = undefined
  disposeRegisteredGitGraphHistory(`${workspaceId}::git-graph`)
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

function clickToastAction(action: unknown): void {
  if (!action || typeof action !== 'object' || !('onClick' in action) || !('label' in action)) {
    throw new Error('Expected Show all branches toast action')
  }
  const { onClick, label } = action
  if (typeof onClick !== 'function') {
    throw new Error('Expected Show all branches toast action handler')
  }
  const view = render(
    createElement('button', { type: 'button', onClick: () => onClick() }, String(label))
  )
  try {
    fireEvent.click(view.getByRole('button'))
  } finally {
    view.unmount()
  }
}

it('pages past commit 100 when Show all branches reveals an older landed target', async () => {
  const controller = gitGraphHistoryForTab(workspaceId)
  detach = controller.attach()
  await controller.settledResult()
  vi.spyOn(commitActions, 'cherryPickRuntimeGit').mockResolvedValue({
    outcome: 'landed',
    commitId: 'commit-101',
    branch: 'main'
  })
  const announce = vi.spyOn(toast, 'message')

  controller.actions.request('cherry-pick', makeItem('head-0'))
  await controller.actions.confirm()

  expect(announce).toHaveBeenCalledTimes(1)
  clickToastAction(announce.mock.calls[0]?.[1]?.action)
  await vi.waitFor(() => {
    expect(controller.view.getState().selectedId).toBe('commit-101')
  })

  expect(useAppStore.getState().gitGraphFiltersByWorktree?.[workspaceId]).toBe('all')
  expect(controller.view.getState().revealId).toBe('commit-101')
  expect(controller.view.getState().result?.items).toHaveLength(105)
  expect(announce).toHaveBeenCalledTimes(1)
})

it('announces the outcome without selecting the missing commit when Show all branches exhausts history', async () => {
  const controller = gitGraphHistoryForTab(workspaceId)
  detach = controller.attach()
  await controller.settledResult()
  vi.spyOn(commitActions, 'cherryPickRuntimeGit').mockResolvedValue({
    outcome: 'landed',
    commitId: 'missing-commit',
    branch: 'main'
  })
  const announce = vi.spyOn(toast, 'message')

  controller.actions.request('cherry-pick', makeItem('head-0'))
  await controller.actions.confirm()

  clickToastAction(announce.mock.calls[0]?.[1]?.action)
  await vi.waitFor(() => {
    expect(announce).toHaveBeenCalledTimes(2)
  })

  expect(controller.view.getState().selectedId).toBe('commit-1')
  expect(controller.view.getState().result?.items).toHaveLength(105)
})
