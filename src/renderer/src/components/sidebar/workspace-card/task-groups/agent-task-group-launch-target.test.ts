import { describe, expect, it } from 'vitest'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAgentTaskGroups } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { resolveTaskGroupLaunchTarget } from './agent-task-group-launch-target'
import { taskGroupWorkspaceRoot } from './agent-task-group-chat-filing'

const REPO = 'repo-1'
const ID = `${REPO}::/work/app`

const groups = (name: string): WorkspaceAgentTaskGroups => ({
  groups: [{ id: name, name, createdAt: 0 }],
  groupIdByTabId: {}
})

/** One host's copy of the workspace; each copy lists the same id. */
function copy(
  hostId: ExecutionHostId | undefined,
  path: string,
  rowGroups: WorkspaceAgentTaskGroups
): Worktree {
  return {
    id: ID,
    repoId: REPO,
    path,
    head: 'head',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    agentTaskGroups: rowGroups,
    ...(hostId ? { hostId } : {})
  }
}

function storeWith(rows: Worktree[]) {
  const store = createTestStore()
  seedStore(store, {
    repos: [{ id: REPO, path: '/work/app', displayName: REPO, badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { [REPO]: rows },
    activeWorktreeId: ID,
    activeWorkspaceExecutionHostId: null
  })
  return store
}

describe('a tab-bar launch into a task group, with two hosts listing one workspace id', () => {
  it('takes its groups from the copy the launch runs on, and launches on that copy', () => {
    const rows = [
      copy('ssh:build', '/remote/app', groups('on build')),
      copy(undefined, '/work/app', groups('here'))
    ]
    const state = storeWith(rows).getState()

    const target = resolveTaskGroupLaunchTarget(state, ID)

    const launchCopy = rows.find((row) =>
      worktreeOwnerMatchesHost(row, target.launchExecutionHostId)
    )
    expect(launchCopy).toBeDefined()
    expect(target.groups).toEqual(launchCopy!.agentTaskGroups!.groups)
    expect(target.workspaceKey).toBe(composeWorktreeHostIdentity(launchCopy!.hostId ?? 'local', ID))
  })
})

describe('the workspace root a group folder is checked against', () => {
  it("is the named host's copy, not another host's copy with the same id", () => {
    const state = storeWith([copy('ssh:build', '/remote/app', groups('on build'))]).getState()

    expect(taskGroupWorkspaceRoot(state, ID, 'ssh:build')).toBe('/remote/app')
    // This host lists no copy, so there is no root and a stored folder is not used.
    expect(taskGroupWorkspaceRoot(state, ID, 'local')).toBeNull()
  })
})
