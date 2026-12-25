import { afterEach, expect, it, vi } from 'vitest'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'

afterEach(() => vi.unstubAllGlobals())

it.each(['ssh:box', 'local'] as const)(
  'still saves an unsaved text after a scan of %s left its workspace out',
  (hostId) => {
    vi.stubGlobal('window', { api: { worktrees: {} } })
    const repoId = TEST_REPO.id
    const away = makeWorktree({ id: `${repoId}::/away`, repoId, path: '/away', hostId })
    const store = createTestStore()
    seedStore(store, {
      repos: [{ ...TEST_REPO, executionHostId: hostId }],
      worktreesByRepo: { [repoId]: [away] },
      openFiles: [
        {
          id: '/away/a.txt',
          filePath: '/away/a.txt',
          relativePath: 'a.txt',
          worktreeId: away.id,
          language: 'plaintext',
          mode: 'edit',
          isDirty: true
        }
      ],
      editorDrafts: { '/away/a.txt': 'typed' }
    })
    expect(
      mergeFetchedWorktrees(store.setState, store.getState, {
        repoId,
        hostId,
        ownerWasMissingAtStart: false,
        requestStartedWorktrees: [away],
        refresh: {
          status: 'admitted',
          executionHostId: hostId,
          result: { repoId, authoritative: true, source: 'git', worktrees: [] }
        }
      })
    ).toBe('applied')
    expect(
      buildWorkspaceSessionPayload(store.getState()).openFilesByWorktree?.[away.id]
    ).toMatchObject([{ filePath: '/away/a.txt', dirtyDraftContent: 'typed' }])
  }
)
