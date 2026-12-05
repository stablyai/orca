import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAgentTaskGroups } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import type * as OwnerLookup from '@/lib/workspace/ownership/worktree-runtime-owner'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'

/** Set to stand in for an owner lookup that conflicting publications leave unresolved. */
const ownerLookup = vi.hoisted((): { unresolved: boolean } => ({ unresolved: false }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerLookup>()
  return {
    ...actual,
    getResourceExecutionHostIdForWorktree: (
      ...args: Parameters<typeof actual.getResourceExecutionHostIdForWorktree>
    ) =>
      ownerLookup.unresolved
        ? UNRESOLVED_OWNER_HOST_ID
        : actual.getResourceExecutionHostIdForWorktree(...args)
  }
})

const { resolveTaskGroupLaunchTarget } = await import('./agent-task-group-launch-target')
const { taskGroupWorkspaceRoot } = await import('./agent-task-group-chat-filing')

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

afterEach(() => {
  ownerLookup.unresolved = false
})

describe('a tab-bar launch into a task group, with two hosts listing one workspace id', () => {
  it('takes its groups and folder root from the copy the launch runs on, and launches on that copy', () => {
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
    // The local copy names no host; its root is still its own, not the SSH copy listed first.
    expect(target.workspaceRoot).toBe(launchCopy!.path)
  })

  it('offers no group when conflicting owners leave the launch without a host', () => {
    ownerLookup.unresolved = true
    const state = storeWith([copy(undefined, '/work/app', groups('here'))]).getState()

    const target = resolveTaskGroupLaunchTarget(state, ID)

    expect(target.groups).toEqual([])
    expect(target.group).toBeNull()
    expect(target.workspaceRoot).toBeNull()
  })
})

describe('the workspace root a group folder is checked against', () => {
  it("is the named host's copy, not another host's copy with the same id", () => {
    const state = storeWith([copy('ssh:build', '/remote/app', groups('on build'))]).getState()

    expect(taskGroupWorkspaceRoot(state, ID, 'ssh:build')).toBe('/remote/app')
    // This host lists no copy, so there is no root and a stored folder is not used.
    expect(taskGroupWorkspaceRoot(state, ID, 'local')).toBeNull()
  })

  it('is the copy that names no host when none is named, not the first copy listed', () => {
    const state = storeWith([
      copy('ssh:build', '/remote/app', groups('on build')),
      copy(undefined, '/work/app', groups('here'))
    ]).getState()

    expect(taskGroupWorkspaceRoot(state, ID, undefined)).toBe('/work/app')
  })

  it('is none when no host is named and only other hosts list the id', () => {
    const state = storeWith([
      copy('ssh:build', '/remote/app', groups('on build')),
      copy('ssh:stage', '/stage/app', groups('on stage'))
    ]).getState()

    expect(taskGroupWorkspaceRoot(state, ID, undefined)).toBeNull()
  })
})
