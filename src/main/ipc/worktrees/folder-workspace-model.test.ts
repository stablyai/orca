import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { mergeRuntimeFolderWorkspace } from '../../runtime/workspaces/catalog/runtime-folder-workspace'
import { getFolderWorkspaceInstanceId, mergeFolderWorkspace } from './folder-workspace-model'

const folderRepo: Repo = {
  id: 'repo-folder',
  path: '/projects/acme',
  displayName: 'acme',
  badgeColor: '#000000',
  addedAt: 1,
  kind: 'folder'
}

const meta: WorktreeMeta = {
  displayName: 'Fix login',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 10,
  smartTier: 'needs-you',
  smartAt: 42
}

describe('folder workspace listing', () => {
  const worktreeId = getFolderWorkspaceInstanceId(folderRepo, 'instance-1')

  it('keeps the Smart sort tier on the IPC listing', () => {
    expect(mergeFolderWorkspace(folderRepo, worktreeId, meta)).toMatchObject({
      smartTier: 'needs-you',
      smartAt: 42
    })
  })

  it('keeps the Smart sort tier on the runtime listing', () => {
    expect(mergeRuntimeFolderWorkspace(folderRepo, worktreeId, meta)).toMatchObject({
      smartTier: 'needs-you',
      smartAt: 42
    })
  })
})
