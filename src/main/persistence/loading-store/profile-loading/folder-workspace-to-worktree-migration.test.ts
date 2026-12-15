import { describe, expect, it } from 'vitest'
import { claudeAccountBindingForWorkspace } from '../../../../shared/agent-accounts/claude/claude-workspace-account-binding'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isWorkspaceOwnedBySomeoneElse } from '../../../../shared/workspace-view/workspace-creator-visibility'
import { mergeFolderWorkspace } from '../../../ipc/worktrees/folder-workspace-model'
import {
  migrateFolderWorkspaceToWorktreeMeta,
  type FolderWorkspaceMigrationState
} from './folder-workspace-to-worktree-migration'

const WORKSPACE_ID = '11111111-2222-4333-8444-555555555555'

const anchorRepo: Repo = {
  id: 'repo-anchor',
  path: '/projects/acme',
  displayName: 'acme',
  badgeColor: '#000000',
  addedAt: 1,
  kind: 'folder'
}

function migrate(overrides: Partial<FolderWorkspace>) {
  const workspace: FolderWorkspace = {
    id: WORKSPACE_ID,
    projectGroupId: 'grp-1',
    projectId: 'project-old',
    name: 'Fix login',
    folderPath: '/projects/acme/fix-login',
    linkedTask: null,
    linkedTaskSourceContext: null,
    comment: 'note',
    isArchived: false,
    isUnread: true,
    isPinned: false,
    sortOrder: 3,
    lastActivityAt: 10,
    createdAt: 5,
    updatedAt: 9,
    ...overrides
  }
  const state: FolderWorkspaceMigrationState = { worktreeMeta: {} }
  const worktreeId = migrateFolderWorkspaceToWorktreeMeta({
    state,
    workspace,
    anchorRepo,
    projectId: 'project-new'
  })
  return { worktreeId, meta: state.worktreeMeta[worktreeId] }
}

describe('migrateFolderWorkspaceToWorktreeMeta', () => {
  it('carries owner and smart sort state, and hides a phone-created workspace on the desktop', () => {
    const { worktreeId, meta } = migrate({
      creatorProvenance: { kind: 'paired-device', deviceId: 'phone-1' },
      smartTier: 'needs-you',
      smartAt: 0,
      lastTerminalUseAt: 42
    })

    expect(meta).toMatchObject({
      creatorProvenance: { kind: 'paired-device', deviceId: 'phone-1' },
      smartTier: 'needs-you',
      smartAt: 0,
      lastTerminalUseAt: 42
    })
    const listed = mergeFolderWorkspace(anchorRepo, worktreeId, meta)
    expect(isWorkspaceOwnedBySomeoneElse(listed, new Map())).toBe(true)
  })

  it('drops folder-title rename state that project instance ids cannot run', () => {
    const { meta } = migrate({
      pendingFirstAgentMessageRename: true,
      firstAgentMessageRenameError: 'generation failed'
    })

    expect(meta).not.toHaveProperty('pendingFirstAgentMessageRename')
    expect(meta).not.toHaveProperty('firstAgentMessageRenameError')
  })

  it('maps re-keyed folder fields onto the worktree meta', () => {
    const { meta } = migrate({})

    expect(meta).toMatchObject({
      instanceId: WORKSPACE_ID,
      projectId: 'project-new',
      displayName: 'Fix login',
      taskFolderRoot: '/projects/acme/fix-login',
      priorWorktreeIds: [`folder:${WORKSPACE_ID}`]
    })
  })

  it('preserves the folder Claude account as a worktree-scoped binding', () => {
    const claudeAccount = { kind: 'managed' as const, accountId: 'folder-account' }
    const { worktreeId, meta } = migrate({ claudeAccount })

    const listed = mergeFolderWorkspace(anchorRepo, worktreeId, meta)
    expect(listed.claudeAccount).toEqual(claudeAccount)
    for (const key of [worktreeId, `worktree:${worktreeId}`]) {
      expect(
        claudeAccountBindingForWorkspace(key, {
          getRepo: (id) => (id === anchorRepo.id ? anchorRepo : undefined),
          getFolderWorkspace: () => undefined,
          getProjectGroups: () => [],
          getWorktree: (id) => (id === worktreeId ? listed : undefined)
        })
      ).toEqual(claudeAccount)
    }
  })
})
