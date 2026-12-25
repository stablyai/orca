import { afterEach, expect, it, vi } from 'vitest'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult,
  Worktree
} from '../../../../../../shared/worktree/types'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { makeWorktree } from '../worktree.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { showKnownLocalWorktrees } from './known-local-worktree-fetch'

const repoId = TEST_REPO.id
const detected = (name: string, fields: Partial<Worktree> = {}): DetectedWorktree => ({
  ...makeWorktree({
    id: `${repoId}::/repo1/${name}`,
    repoId,
    path: `/repo1/${name}`,
    hostId: 'local',
    ...fields
  }),
  ownership: 'orca-managed',
  selectedCheckout: false,
  visible: true
})
const listing = (
  worktrees: DetectedWorktree[],
  fields: Partial<DetectedWorktreeListResult> = {}
): DetectedWorktreeListResult => ({
  repoId,
  repoKind: 'git',
  authoritative: false,
  source: 'git',
  worktrees,
  ...fields
})
const paths = (rows: readonly Worktree[] | undefined) => rows?.map((worktree) => worktree.path)

function windowWith(known: () => Promise<DetectedWorktreeListResult[]>) {
  const listKnownLocal = vi.fn(known)
  const updateMeta = vi.fn(async () => undefined)
  vi.stubGlobal('window', {
    ...globalThis.window,
    api: { worktrees: { listKnownLocal, updateMeta } }
  })
  const store = createTestStore()
  seedStore(store, { repos: [TEST_REPO], worktreesByRepo: {} })
  const rows = () => selectWorktreesByRepo(store.getState())[repoId]
  return {
    store,
    rows,
    listKnownLocal,
    updateMeta,
    show: () => showKnownLocalWorktrees(store.setState, store.getState),
    /** The first real check, which started when `started` was on screen. */
    check: (worktrees: DetectedWorktree[], started: Worktree[] | undefined) =>
      mergeFetchedWorktrees(store.setState, store.getState, {
        repoId,
        hostId: 'local',
        ownerWasMissingAtStart: false,
        requestStartedWorktrees: started,
        refresh: {
          status: 'admitted',
          executionHostId: 'local',
          result: listing(worktrees, { authoritative: true })
        }
      })
  }
}

afterEach(() => vi.unstubAllGlobals())

it('shows last-known rows without treating them as checked, then lets the scan correct them', async () => {
  const view = windowWith(async () => [listing([detected('kept'), detected('deleted-outside')])])

  await view.show()
  expect(paths(view.rows())).toEqual(['/repo1/kept', '/repo1/deleted-outside'])
  expect(view.store.getState().detectedWorktreesByRepo[repoId]).toBeUndefined()

  view.check([detected('kept'), detected('added-outside')], view.rows())
  expect(paths(view.rows())).toEqual(['/repo1/kept', '/repo1/added-outside'])
  expect(view.rows()?.some((worktree) => worktree.unverified)).toBe(false)

  await view.show()
  expect(view.listKnownLocal).toHaveBeenCalledTimes(1)
})

// The known row pairs an old branch with links saved for the branch checked out since.
it.each([
  ['the first check', false],
  ['a status update before the first check', true]
])('keeps the review and push target when %s reports another branch', async (_from, status) => {
  const links = { linkedPR: 42, pushTarget: { remoteName: 'origin', branchName: 'new' } }
  const now = { branch: 'refs/heads/new', head: 'bbb', ...links }
  const view = windowWith(async () => [
    listing([detected('task', { branch: 'refs/heads/old', head: 'aaa', ...links })])
  ])
  await view.show()
  const started = view.rows()
  if (status) {
    const identity = { branch: now.branch, head: now.head }
    view.store.getState().updateWorktreeGitIdentity(`${repoId}::/repo1/task`, identity, 'local')
    expect(view.rows()?.[0]).toMatchObject(now)
  }
  view.check([detected('task', now)], started)
  await Promise.resolve()
  expect(view.rows()?.[0]).toMatchObject(now)
  expect(view.updateMeta).not.toHaveBeenCalled()
})

it.each([
  ['moved to another host', { ...TEST_REPO, executionHostId: 'runtime:paired' as const }],
  ['became a folder project', { ...TEST_REPO, kind: 'folder' as const }]
])('drops a late answer for a project that %s meanwhile', async (_change, repo) => {
  let answer!: (known: DetectedWorktreeListResult[]) => void
  const view = windowWith(() => new Promise((resolve) => (answer = resolve)))
  const showing = view.show()
  view.store.setState({ repos: [repo] })
  answer([listing([detected('task')])])
  await showing
  expect(view.rows()).toBeUndefined()
})
