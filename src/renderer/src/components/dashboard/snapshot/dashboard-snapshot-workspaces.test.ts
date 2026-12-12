import { expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { DashboardWorkspaceState } from './dashboard-snapshot-workspaces'
import { collectActiveDashboardWorkspaces } from './dashboard-snapshot-workspaces'

const REPO_ID = 'repo-shared'
const HOST_A = toRuntimeExecutionHostId('server-a')
const HOST_B = toRuntimeExecutionHostId('server-b')

function makeRepo(executionHostId: ExecutionHostId, id = REPO_ID): Repo {
  return {
    id,
    path: `/repos/${id}/${executionHostId}`,
    displayName: `Server ${executionHostId}`,
    badgeColor: '#6366f1',
    addedAt: 1,
    executionHostId
  }
}

function makeWorktree(hostId: ExecutionHostId): Worktree {
  return {
    id: `${REPO_ID}::/repos/${REPO_ID}/main`,
    repoId: REPO_ID,
    path: `/repos/${REPO_ID}/main`,
    head: 'abc1234',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    hostId
  }
}

function twins(rows: Worktree[]): DashboardWorkspaceState {
  return {
    repos: [makeRepo(HOST_A), makeRepo(HOST_B)],
    worktreesByRepo: { [REPO_ID]: rows }
  }
}

it('reads a worktree bucket shared by same-id repo twins once', () => {
  expect(collectActiveDashboardWorkspaces(twins([makeWorktree(HOST_A)]))).toHaveLength(1)
})

it('keeps separate workspaces of the same twin each on their own card', () => {
  const state = twins([
    makeWorktree(HOST_A),
    { ...makeWorktree(HOST_A), id: 'repo-shared::feature' }
  ])
  expect(collectActiveDashboardWorkspaces(state)).toHaveLength(2)
})

it('keeps a folder workspace that shares an id with a git worktree out of the dedupe', () => {
  const state: DashboardWorkspaceState = {
    ...twins([makeWorktree(HOST_A)]),
    folderWorkspaces: [
      {
        id: 'folder-shared',
        projectGroupId: 'group-1',
        name: 'shared',
        folderPath: '/repos/shared',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    projectGroups: []
  }
  expect(collectActiveDashboardWorkspaces(state)).toHaveLength(2)
})

it('lists a repo registered on a single host without consulting its siblings', () => {
  const state: DashboardWorkspaceState = {
    repos: [makeRepo(HOST_A), makeRepo(HOST_B, 'repo-other')],
    worktreesByRepo: { [REPO_ID]: [makeWorktree(HOST_A)], 'repo-other': [] }
  }
  expect(collectActiveDashboardWorkspaces(state)).toHaveLength(1)
})

it('draws a worktree on the twin that owns its host', () => {
  // The bucket row's repoId names whichever twin listed it last; the card must still use the owner.
  const state: DashboardWorkspaceState = {
    repos: [makeRepo(HOST_A), makeRepo(HOST_B)],
    worktreesByRepo: { [REPO_ID]: [{ ...makeWorktree(HOST_B), repoId: REPO_ID }] }
  }
  const [workspace] = collectActiveDashboardWorkspaces(state)
  expect(workspace.repo?.executionHostId).toBe(HOST_B)
})
