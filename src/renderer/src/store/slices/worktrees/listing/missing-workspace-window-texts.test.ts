import { afterEach, expect, it, vi } from 'vitest'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getKnownRepoWorktreeIds } from '../../../repos/repo-worktree-ids'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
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

it('drops only the texts that waited for a missing workspace once it was removed in Orca', () => {
  vi.stubGlobal('window', { api: { worktrees: {} } })
  const repoId = TEST_REPO.id
  const away = `${repoId}::/away`
  const moved = {
    filePath: '/away/moved.txt',
    relativePath: 'moved.txt',
    worktreeId: away,
    language: 'plaintext',
    dirtyDraftContent: 'typed before a move'
  }
  const waiting = { ...moved, filePath: '/away/a.txt', workspaceMissing: true as const }
  const otherAway = 'other-repo::/away'
  const waitingElsewhere = { ...waiting, worktreeId: otherAway }
  const store = createTestStore()
  seedStore(store, {
    repos: [{ ...TEST_REPO, executionHostId: 'local' }],
    strandedEditorDrafts: { [away]: [moved, waiting], [otherAway]: [waitingElsewhere] }
  })
  mergeFetchedWorktrees(store.setState, store.getState, {
    repoId,
    hostId: 'local',
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: [],
    refresh: {
      status: 'admitted',
      executionHostId: 'local',
      result: {
        repoId,
        authoritative: true,
        source: 'git',
        worktrees: [],
        removedInOrca: [away]
      }
    }
  })
  expect(store.getState().strandedEditorDrafts).toEqual({
    [away]: [moved],
    [otherAway]: [waitingElsewhere]
  })
})

const twin: ExecutionHostId = 'runtime:env1'

it('keeps the tabs of a worktree that is only unreadable, and drops them once it is removed', () => {
  vi.stubGlobal('window', { api: { worktrees: {} } })
  const repoId = TEST_REPO.id
  const away = makeWorktree({ id: `${repoId}::/away`, repoId, path: '/away', hostId: 'local' })
  const store = createTestStore()
  seedStore(store, {
    repos: [
      { ...TEST_REPO, executionHostId: 'local' },
      { ...TEST_REPO, executionHostId: twin }
    ],
    worktreesByRepo: { [repoId]: [away] },
    tabsByWorktree: { [away.id]: [makeTab({ id: 'tab', worktreeId: away.id })] },
    hasHydratedWorktreePurge: true
  })
  const list = (
    keptWorktreeIds?: string[],
    hostId: ExecutionHostId = 'local',
    authoritative = true
  ) =>
    mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [],
      refresh: {
        status: 'admitted',
        executionHostId: hostId,
        result: { repoId, authoritative, source: 'git', worktrees: [], keptWorktreeIds }
      }
    })
  list([away.id])
  list([away.id])
  list(undefined, twin)
  list(undefined, 'local', false)
  list(undefined, twin)
  expect(store.getState().tabsByWorktree[away.id]).toHaveLength(1)
  expect(store.getState().detectedWorktreesByRepo[repoId]?.keptWorktreeIds).toEqual([away.id])
  // Removing the project on one host must end that host's kept worktrees and no other's.
  expect(getKnownRepoWorktreeIds(store.getState(), repoId, 'local')).toEqual([away.id])
  expect(getKnownRepoWorktreeIds(store.getState(), repoId, twin)).toEqual([])
  list()
  expect(store.getState().tabsByWorktree[away.id]).toBeUndefined()
})
