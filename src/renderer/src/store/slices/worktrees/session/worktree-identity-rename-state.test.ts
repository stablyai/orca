import { expect, it } from 'vitest'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { ownedEditorFileId } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { ClosedEditorTabSnapshot } from '../../editor/types/open-file'
import { buildWorktreeRenameState } from './worktree-identity-rename-state'

it('moves local closed editor paths and their reopen ids, and renames remote ones in place', () => {
  const oldRoot = 'folder::/old'
  const newRoot = 'folder::/new'
  const closed = (filePath: string, extra: Partial<ClosedEditorTabSnapshot> = {}) => ({
    filePath,
    relativePath: 'a.txt',
    worktreeId: oldRoot,
    language: 'plaintext',
    mode: 'edit' as const,
    ...extra
  })
  const store = createTestStore()
  store.setState({
    recentlyClosedEditorTabsByWorktree: {
      [oldRoot]: [
        closed('/old/a.txt', { reopenId: '/old/a.txt' }),
        closed('/old/b.txt', { reopenId: ownedEditorFileId('/old/b.txt', oldRoot, null) }),
        closed('/old/c.txt', { mode: 'diff', reopenId: `${oldRoot}::diff::unstaged::c.txt` }),
        closed('/old/r.txt', { runtimeEnvironmentId: 'server', reopenId: 'server-id' })
      ]
    }
  })
  const renamed = buildWorktreeRenameState(store.getState(), oldRoot, newRoot)
  expect(renamed.recentlyClosedEditorTabsByWorktree?.[newRoot]).toEqual([
    closed('/new/a.txt', { worktreeId: newRoot, reopenId: '/new/a.txt' }),
    closed('/new/b.txt', {
      worktreeId: newRoot,
      reopenId: ownedEditorFileId('/new/b.txt', newRoot, null)
    }),
    closed('/new/c.txt', {
      worktreeId: newRoot,
      mode: 'diff',
      reopenId: `${newRoot}::diff::unstaged::c.txt`
    }),
    closed('/old/r.txt', {
      worktreeId: newRoot,
      runtimeEnvironmentId: 'server',
      reopenId: 'server-id'
    })
  ])
})
