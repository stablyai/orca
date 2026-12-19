// Hiding a workspace is one metadata stamp; showing it again leaves no trace behind.
import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mergeFolderWorkspace } from '../../../ipc/worktrees/folder-workspace-model'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { mergeRuntimeFolderWorkspace } from '../../../runtime/workspaces/catalog/runtime-folder-workspace'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const git = {
  path: '/work/feature',
  head: 'abc',
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false
}

const folderRepo: Repo = {
  id: 'notes',
  path: '/work/notes',
  displayName: 'notes',
  badgeColor: '#888',
  addedAt: 1,
  kind: 'folder'
}

describe('the hidden-workspace stamp in metadata', () => {
  it('saves a hide, and a show drops the field instead of saving null', () => {
    const hidden = mergeWorktreeMetaForWrite(undefined, { hiddenAt: 1700 })
    expect(hidden.hiddenAt).toBe(1700)

    const shown = mergeWorktreeMetaForWrite(hidden, { hiddenAt: null })
    expect(shown).not.toHaveProperty('hiddenAt')
    // An unrelated write keeps an existing hide.
    expect(mergeWorktreeMetaForWrite(hidden, { comment: 'wip' }).hiddenAt).toBe(1700)
  })

  it('lists the stamp on the worktree the sidebar reads, and nothing when unset', () => {
    const meta = mergeWorktreeMetaForWrite(undefined, { hiddenAt: 1700 })
    expect(mergeWorktree('repo', git, meta).hiddenAt).toBe(1700)
    expect(mergeWorktree('repo', git, undefined)).not.toHaveProperty('hiddenAt')
  })

  it('lists the stamp on a folder project workspace too, on both read paths', () => {
    const meta = mergeWorktreeMetaForWrite(undefined, { hiddenAt: 1700 })
    expect(mergeFolderWorkspace(folderRepo, 'notes::/work/notes', meta).hiddenAt).toBe(1700)
    expect(mergeRuntimeFolderWorkspace(folderRepo, 'notes::/work/notes', meta).hiddenAt).toBe(1700)
    const shown = mergeWorktreeMetaForWrite(meta, { hiddenAt: null })
    expect(mergeFolderWorkspace(folderRepo, 'notes::/work/notes', shown)).not.toHaveProperty(
      'hiddenAt'
    )
  })
})
