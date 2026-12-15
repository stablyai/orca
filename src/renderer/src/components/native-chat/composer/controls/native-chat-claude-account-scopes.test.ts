import { describe, expect, it } from 'vitest'
import { claudeAccountBindingForWorkspace } from '../../../../../../shared/agent-accounts/claude/claude-workspace-account-binding'
import { claudeAccountDefaultScopes } from './native-chat-claude-account-scopes'

const work = { kind: 'managed', accountId: 'work-1' } as const
const own = { kind: 'managed', accountId: 'own-1' } as const

const state: Parameters<typeof claudeAccountDefaultScopes>[0] = {
  repos: [
    { id: 'own', displayName: 'Own', claudeAccount: own, projectGroupId: 'child' },
    { id: 'inherits', displayName: 'Inherits', projectGroupId: 'child' },
    { id: 'loose', displayName: 'Loose', projectGroupId: null },
    { id: 'ssh', displayName: 'Ssh', projectGroupId: 'child', connectionId: 'c1' }
  ],
  projectGroups: [
    { id: 'parent', name: 'Parent', parentGroupId: null, claudeAccount: work },
    { id: 'child', name: 'Child', parentGroupId: 'parent' }
  ],
  folderWorkspaces: [
    { id: 'f1', name: 'Folder one', projectGroupId: 'child' },
    { id: 'f-own', name: 'Folder own', projectGroupId: 'child', claudeAccount: own }
  ]
}

const hostLookup = {
  getRepo: (id: string) => state.repos.find((repo) => repo.id === id),
  getFolderWorkspace: (id: string) => state.folderWorkspaces?.find((folder) => folder.id === id),
  getProjectGroups: () => state.projectGroups
}

describe('claudeAccountDefaultScopes', () => {
  it('offers first the scope whose account the host launches on, and never a foreign one', () => {
    for (const workspaceId of ['worktree:own::C:/r', 'worktree:inherits::C:/r', 'folder:f1']) {
      const [nearest] = claudeAccountDefaultScopes(state, workspaceId)
      expect(nearest?.accountId).toBe(
        claudeAccountBindingForWorkspace(workspaceId, hostLookup)?.accountId
      )
    }
    // An inherited default is changed in the group that holds it, not the unbound child.
    expect(
      claudeAccountDefaultScopes(state, 'worktree:inherits::C:/r').map((scope) => scope.kind)
    ).toEqual(['group', 'project'])
    expect(claudeAccountDefaultScopes(state, 'worktree:inherits::C:/r')[0]).toMatchObject({
      groupId: 'parent'
    })
    // A project's own account shadows its group, so only the project is offered.
    expect(claudeAccountDefaultScopes(state, 'worktree:own::C:/r')).toHaveLength(1)
    expect(claudeAccountDefaultScopes(state, 'folder:f1').map((scope) => scope.kind)).toEqual([
      'group',
      'folder'
    ])
    expect(claudeAccountDefaultScopes(state, 'folder:f1')[0]).toMatchObject({
      kind: 'group',
      groupId: 'parent'
    })
    expect(claudeAccountDefaultScopes(state, 'folder:f-own')).toEqual([
      { kind: 'folder', folderWorkspaceId: 'f-own', name: 'Folder own', accountId: 'own-1' }
    ])
    expect(claudeAccountDefaultScopes(state, 'worktree:ssh::C:/r')).toEqual([])
  })

  it('keeps a migrated folder default scoped to its worktree', () => {
    const migrated = {
      ...state,
      worktreesByRepo: {
        inherits: [
          {
            id: 'inherits::C:/folder',
            displayName: 'Migrated folder',
            claudeAccount: own,
            hostId: 'local' as const
          }
        ]
      }
    }
    const workspaceId = 'worktree:inherits::C:/folder'
    const [scope] = claudeAccountDefaultScopes(migrated, workspaceId)

    expect(scope).toMatchObject({ kind: 'worktree', name: 'Migrated folder', accountId: 'own-1' })
    expect(
      claudeAccountBindingForWorkspace(workspaceId, {
        ...hostLookup,
        getWorktree: (id) =>
          Object.values(migrated.worktreesByRepo)
            .flat()
            .find((worktree) => worktree.id === id)
      })
    ).toEqual(own)
    expect(
      claudeAccountBindingForWorkspace('worktree:inherits::C:/sibling', {
        ...hostLookup,
        getWorktree: (id) =>
          Object.values(migrated.worktreesByRepo)
            .flat()
            .find((worktree) => worktree.id === id)
      })
    ).toEqual(work)
  })
})
