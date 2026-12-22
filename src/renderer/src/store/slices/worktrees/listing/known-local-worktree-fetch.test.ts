import { afterEach, expect, it, vi } from 'vitest'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { makeWorktree } from '../worktree.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { showKnownLocalWorktrees } from './known-local-worktree-fetch'

const repoId = TEST_REPO.id
const row = (name: string): Worktree =>
  makeWorktree({ id: `${repoId}::/repo1/${name}`, repoId, path: `/repo1/${name}`, hostId: 'local' })
const detected = (name: string): DetectedWorktree => ({
  ...row(name),
  ownership: 'orca-managed',
  selectedCheckout: false,
  visible: true
})
const paths = (rows: readonly Worktree[] | undefined) => rows?.map((worktree) => worktree.path)

afterEach(() => vi.unstubAllGlobals())

it('shows last-known rows without treating them as checked, then lets the scan correct them', async () => {
  const listKnownLocal = vi.fn(async () => [
    {
      repoId,
      authoritative: false,
      source: 'git' as const,
      worktrees: [detected('kept'), detected('deleted-outside')]
    }
  ])
  vi.stubGlobal('window', { ...globalThis.window, api: { worktrees: { listKnownLocal } } })
  const store = createTestStore()
  seedStore(store, { repos: [TEST_REPO], worktreesByRepo: {} })

  await showKnownLocalWorktrees(store.setState)
  const shown = selectWorktreesByRepo(store.getState())[repoId]
  expect(paths(shown)).toEqual(['/repo1/kept', '/repo1/deleted-outside'])
  expect(store.getState().detectedWorktreesByRepo[repoId]).toBeUndefined()

  mergeFetchedWorktrees(store.setState, store.getState, {
    repoId,
    hostId: 'local',
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: shown,
    refresh: {
      status: 'admitted',
      executionHostId: 'local',
      result: {
        repoId,
        authoritative: true,
        source: 'git',
        worktrees: [detected('kept'), detected('added-outside')]
      }
    }
  })
  const corrected = ['/repo1/kept', '/repo1/added-outside']
  expect(paths(selectWorktreesByRepo(store.getState())[repoId])).toEqual(corrected)

  // A late answer never replaces rows a scan already listed.
  await showKnownLocalWorktrees(store.setState)
  expect(paths(selectWorktreesByRepo(store.getState())[repoId])).toEqual(corrected)
})
