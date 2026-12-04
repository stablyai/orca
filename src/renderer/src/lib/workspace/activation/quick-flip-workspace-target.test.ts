import { describe, expect, it } from 'vitest'
import { findQuickFlipWorkspaceId } from './quick-flip-workspace-target'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

const A = makeWorktree({ id: 'repo-1::/a', repoId: 'repo-1', path: '/a', hostId: 'local' })
const B = makeWorktree({ id: 'repo-1::/b', repoId: 'repo-1', path: '/b', hostId: 'local' })
const FOLDER = makeFolderWorkspace({ id: 'fw-1', name: 'FW', folderPath: '/fw' })
const FOLDER_KEY = folderWorkspaceKey('fw-1')

const catalog = {
  folderWorkspaces: [FOLDER],
  worktreesByRepo: { 'repo-1': [A, B] }
}

describe('findQuickFlipWorkspaceId', () => {
  it('returns the previous live workspace, alternating A/B', () => {
    const s = {
      ...catalog,
      worktreeNavHistory: [A.id, B.id],
      worktreeNavHistoryIndex: 1
    }
    expect(findQuickFlipWorkspaceId(s, B.id)).toBe(A.id)
    // After the flip, B appended again: clicking A flips back to B.
    const flipped = {
      ...catalog,
      worktreeNavHistory: [A.id, B.id, A.id],
      worktreeNavHistoryIndex: 2
    }
    expect(findQuickFlipWorkspaceId(flipped, A.id)).toBe(B.id)
  })

  it('skips view entries and dead workspaces', () => {
    const s = {
      ...catalog,
      worktreeNavHistory: [A.id, 'ghost::/gone', 'tasks', B.id],
      worktreeNavHistoryIndex: 3
    }
    expect(findQuickFlipWorkspaceId(s, B.id)).toBe(A.id)
  })

  it('resolves folder workspace keys', () => {
    const s = {
      ...catalog,
      worktreeNavHistory: [FOLDER_KEY, A.id],
      worktreeNavHistoryIndex: 1
    }
    expect(findQuickFlipWorkspaceId(s, A.id)).toBe(FOLDER_KEY)
  })

  it('returns null when there is no earlier live workspace', () => {
    const s = {
      ...catalog,
      worktreeNavHistory: [B.id],
      worktreeNavHistoryIndex: 0
    }
    expect(findQuickFlipWorkspaceId(s, B.id)).toBeNull()
  })
})
