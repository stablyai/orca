import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { migrateWorkspaceSessionWorktreeIdentity } from './worktree-identity-session-migration'

const row = (filePath: string, worktreeId: string) => ({
  filePath,
  relativePath: 'a.txt',
  worktreeId,
  language: 'plaintext',
  dirtyDraftContent: filePath
})

it('moves a row into a path that another moving row frees, as on a move to the parent folder', () => {
  const oldRoot = 'folder::/parent/old'
  const newRoot = 'folder::/parent'
  const session = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [oldRoot]: [row('/parent/old/old/a.txt', oldRoot), row('/parent/old/a.txt', oldRoot)]
    }
  }
  const moved = migrateWorkspaceSessionWorktreeIdentity(session, oldRoot, newRoot, {
    moveFolderPaths: true
  })
  expect(moved?.openFilesByWorktree?.[newRoot].map((file) => file.filePath)).toEqual([
    '/parent/old/a.txt',
    '/parent/a.txt'
  ])
})

it('keeps a row at its old path when a row that stays holds its new path, in each source bucket', () => {
  const oldRoot = 'folder::/x/old'
  const newRoot = 'folder::/x/new'
  const qualifiedOld = worktreeWorkspaceKey(oldRoot)
  const session = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [qualifiedOld]: [row('/x/old/c.txt', oldRoot), row('/x/new/c.txt', oldRoot)]
    }
  }
  const moved = migrateWorkspaceSessionWorktreeIdentity(session, oldRoot, newRoot, {
    moveFolderPaths: true
  })
  expect(
    moved?.openFilesByWorktree?.[worktreeWorkspaceKey(newRoot)].map((file) => file.filePath)
  ).toEqual(['/x/old/c.txt', '/x/new/c.txt'])
})

it('moves a hidden frontmatter setting to the moved file ID', () => {
  const oldRoot = 'folder::/old'
  const newRoot = 'folder::/new'
  const session = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [oldRoot]: [row('/old/a.md', oldRoot), row('/old/b.md', oldRoot)] },
    markdownFrontmatterVisible: {
      '/old/a.md': false,
      [ownedEditorFileId('/old/b.md', oldRoot, null)]: false,
      '/old/closed.md': false,
      '/new/e.md': false,
      '/elsewhere/c.md': false
    }
  }
  expect(
    migrateWorkspaceSessionWorktreeIdentity(session, oldRoot, newRoot, { moveFolderPaths: true })
      ?.markdownFrontmatterVisible
  ).toEqual({
    '/new/a.md': false,
    [ownedEditorFileId('/new/b.md', newRoot, null)]: false,
    '/old/closed.md': false,
    '/new/e.md': false,
    '/elsewhere/c.md': false
  })
  expect(
    migrateWorkspaceSessionWorktreeIdentity(session, newRoot, oldRoot, { moveFolderPaths: true })
  ).toBeNull()
  expect(
    migrateWorkspaceSessionWorktreeIdentity(session, oldRoot, newRoot)?.markdownFrontmatterVisible
  ).toBe(session.markdownFrontmatterVisible)
})
