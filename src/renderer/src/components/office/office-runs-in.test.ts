import { describe, expect, it } from 'vitest'
import type { OfficeCatalog } from './office-runs-in'
import {
  describeOfficeRunsIn,
  findOfficeWorktree,
  findProjectGroupOnHost,
  resolveOfficeRunsIn
} from './office-runs-in'
import type { Office } from '../../../../shared/offices/office-record'
import type { AppState } from '@/store/types'
import { initialRunsInDraft } from './office-runs-in-draft'

const WORKTREE = 'repo::/work/app'

/** The same workspace id listed by this computer and by an SSH host. */
function catalog(): OfficeCatalog {
  const row = (repoId: string, hostId: string, branch: string) => ({
    id: WORKTREE,
    repoId,
    hostId,
    branch,
    displayName: branch,
    isMainWorktree: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  return {
    repos: [
      { id: 'repo-local', displayName: 'App (local)' },
      { id: 'repo-ssh', displayName: 'App (box)' }
    ],
    worktreesByRepo: {
      'repo-local': [row('repo-local', 'local', 'main')],
      'repo-ssh': [row('repo-ssh', 'ssh:box', 'remote-main')]
    },
    agentTaskGroupsByWorkspace: {}
  } as unknown as OfficeCatalog
}

/** The catalog with a task group on each host's copy, both under the same id. */
function catalogWithGroups(): OfficeCatalog {
  const base = catalog()
  const withGroup = (repoId: string, name: string) =>
    base.worktreesByRepo[repoId].map((row) => ({
      ...row,
      agentTaskGroups: { groups: [{ id: 'group-1', name, createdAt: 0 }], groupIdByTabId: {} }
    }))
  return {
    ...base,
    worktreesByRepo: {
      'repo-local': withGroup('repo-local', 'Local group'),
      'repo-ssh': withGroup('repo-ssh', 'Box group')
    }
  }
}

function office(runsIn: Office['runsIn']): Office {
  return {
    id: 'office-1',
    name: 'Office',
    createdAt: 0,
    members: [],
    bot: { mode: 'off' },
    runsIn,
    posts: []
  }
}

describe('findOfficeWorktree', () => {
  it("finds the workspace on the office's saved host", () => {
    expect(findOfficeWorktree(catalog(), WORKTREE, 'ssh:box')?.repoId).toBe('repo-ssh')
    expect(findOfficeWorktree(catalog(), WORKTREE, 'local')?.repoId).toBe('repo-local')
  })

  it('treats an id listed on two hosts as missing when no host was saved', () => {
    expect(findOfficeWorktree(catalog(), WORKTREE, undefined)).toBeNull()
  })

  it("names the saved host's project and workspace", () => {
    expect(
      describeOfficeRunsIn(catalog(), { worktreeId: WORKTREE, executionHostId: 'ssh:box' })
    ).toMatchObject({ project: 'App (box)' })
  })
})

describe('resolveOfficeRunsIn', () => {
  it("launches on the office's saved host and files under that host's task group", () => {
    expect(
      resolveOfficeRunsIn(
        catalogWithGroups(),
        office({ worktreeId: WORKTREE, executionHostId: 'ssh:box', taskGroupId: 'group-1' })
      )
    ).toEqual({
      worktreeId: WORKTREE,
      executionHostId: 'ssh:box',
      taskGroup: { id: 'group-1', name: 'Box group' }
    })
  })

  it('refuses a workspace two hosts list when the office saved no host', () => {
    expect(resolveOfficeRunsIn(catalogWithGroups(), office({ worktreeId: WORKTREE }))).toBeNull()
  })
})

/** One workspace reached through a paired runtime: its row names that runtime, not a host id. */
function runtimeOwnedCatalog(): OfficeCatalog {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  return {
    repos: [{ id: 'repo-env', displayName: 'App (paired)' }],
    worktreesByRepo: {
      'repo-env': [
        {
          id: WORKTREE,
          repoId: 'repo-env',
          runtimeOwnerEnvironmentId: 'env-1',
          branch: 'main',
          displayName: 'main',
          isMainWorktree: true,
          agentTaskGroups: {
            groups: [{ id: 'group-1', name: 'Paired group', createdAt: 0 }],
            groupIdByTabId: {}
          }
        }
      ]
    },
    agentTaskGroupsByWorkspace: {}
  } as unknown as OfficeCatalog
}

describe('a workspace owned by a paired runtime', () => {
  it('launches a legacy office on the runtime that owns its row', () => {
    const resolved = resolveOfficeRunsIn(
      runtimeOwnedCatalog(),
      office({ worktreeId: WORKTREE, taskGroupId: 'group-1' })
    )
    expect(resolved?.executionHostId).toBe('runtime:env-1')
    expect(resolved?.taskGroup?.name).toBe('Paired group')
  })

  it("keeps the office's task group in its settings draft", () => {
    const draft = initialRunsInDraft(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the draft reads only the catalog fields.
      runtimeOwnedCatalog() as unknown as AppState,
      { worktreeId: WORKTREE, executionHostId: 'runtime:env-1', taskGroupId: 'group-1' },
      null
    )
    expect(draft.taskGroup).toEqual({ kind: 'existing', id: 'group-1' })
  })
})

describe('findProjectGroupOnHost', () => {
  const groups = [
    { id: 'group-1', name: 'On this computer' },
    { id: 'group-1', name: 'On the box', executionHostId: 'ssh:box' }
  ]

  it("finds the group on the project's host when another host has a group with the same id", () => {
    expect(findProjectGroupOnHost(groups, 'group-1', { executionHostId: 'ssh:box' })?.name).toBe(
      'On the box'
    )
    expect(findProjectGroupOnHost(groups, 'group-1', {})?.name).toBe('On this computer')
  })

  it('finds nothing when only another host has the group', () => {
    expect(
      findProjectGroupOnHost(groups.slice(0, 1), 'group-1', { executionHostId: 'ssh:box' })
    ).toBeUndefined()
  })
})
