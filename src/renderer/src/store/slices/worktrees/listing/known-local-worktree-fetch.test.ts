import { afterEach, expect, it, vi } from 'vitest'
import type { DetectedWorktree, DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'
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

function windowWith(
  known: () => Promise<DetectedWorktreeListResult[]>,
  listDetected?: () => Promise<DetectedWorktreeListResult>
) {
  const listKnownLocal = vi.fn(known)
  const updateMeta = vi.fn(
    async (_args: { updates: Partial<Worktree> }): Promise<Worktree | null | void> => {}
  )
  vi.stubGlobal('window', {
    ...globalThis.window,
    api: { worktrees: { listKnownLocal, listDetected, updateMeta } }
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

// The switch happened while Orca was closed, so the first row already shows the new branch.
it.each([
  ['clears the review and push target of the branch checked out before a restart', 'cleared', null],
  ['keeps a review another window linked after that switch', 'relinked', 99]
])('%s', async (_case, name, relinked) => {
  const now = { branch: 'refs/heads/new', head: 'bbb' }
  const pushTarget = { remoteName: 'origin', branchName: 'old', localBranchName: 'old' }
  const old = { linkedPR: 42, pushTarget }
  const saved = relinked ? { linkedPR: relinked } : old
  const view = windowWith(
    async () => [listing([detected(name, { ...now, ...old })])],
    async () => listing([detected(name, { ...now, ...saved })], { authoritative: true })
  )
  await view.show()
  view.store.getState().updateWorktreeGitIdentity(`${repoId}::/repo1/${name}`, now, 'local')
  await vi.waitFor(() => expect(view.rows()?.[0]?.linkedPR).toBe(relinked))
  expect(view.rows()?.[0]?.pushTarget).toBeUndefined()
  expect(view.updateMeta).toHaveBeenCalledTimes(relinked ? 0 : 1)
})

// The lookup was offline when the review was linked, so only the link and its branch were saved.
it('never pushes a branch checked out while Orca was closed to the review linked before', async () => {
  const now = { branch: 'refs/heads/new', head: 'bbb' }
  const id = `${repoId}::/repo1/no-target`
  const saved = detected('no-target', { ...now, linkedPR: 42, reviewLinkBranch: 'old' })
  const view = windowWith(
    async () => [listing([saved])],
    async () => listing([saved], { authoritative: true })
  )
  const resolvePrBase = async () => ({ pushTarget: { remoteName: 'origin', branchName: 'old' } })
  Object.assign(window.api.worktrees, { resolvePrBase })
  await view.show()
  await view.store.getState().ensureHostedReviewPushTarget(id)
  expect(view.rows()?.[0]?.pushTarget).toBeUndefined()
  view.store.getState().updateWorktreeGitIdentity(id, now, 'local')
  await vi.waitFor(() => expect(view.rows()?.[0]?.linkedPR).toBeNull())
})

it('keeps a review linked beside the push target of the branch checked out before a restart', async () => {
  const now = { branch: 'refs/heads/new', head: 'bbb' }
  const pushTarget = { remoteName: 'origin', branchName: 'old', localBranchName: 'old' }
  const id = `${repoId}::/repo1/linked`
  let saved = detected('linked', { ...now, pushTarget })
  const view = windowWith(
    async () => [listing([saved])],
    async () => listing([saved], { authoritative: true })
  )
  view.updateMeta.mockImplementation(async ({ updates }) => {
    saved = { ...saved, ...updates }
  })
  await view.show()
  await view.store
    .getState()
    .updateWorktreeMeta(id, { linkedPR: 99 }, { suppressHostedReviewRefresh: true })
  view.store.getState().updateWorktreeGitIdentity(id, now, 'local')
  await new Promise((resolve) => setImmediate(resolve))
  expect(view.rows()?.[0]?.linkedPR).toBe(99)
  expect(view.rows()?.[0]?.pushTarget).toBeUndefined()
  expect(saved.linkedPR).toBe(99)
})

// A terminal checkout reaches Git before the window, which still shows the old branch.
it.each([
  ['the window catches up', 'catches-up', false],
  ['a restart', 'restarts', true]
])(
  'keeps a review linked before the window saw its branch once %s',
  async (_when, name, restart) => {
    const now = { branch: 'refs/heads/new', head: 'bbb' }
    const id = `${repoId}::/repo1/${name}`
    let saved = detected(name, { branch: 'refs/heads/old', head: 'aaa' })
    const open = () =>
      windowWith(
        async () => [listing([saved])],
        async () => listing([saved], { authoritative: true })
      )
    let view = open()
    // The host stamps the checked-out branch on a link that names none.
    view.updateMeta.mockImplementation(async ({ updates }) => {
      saved = { ...saved, reviewLinkBranch: 'new', ...updates }
      return saved
    })
    await view.show()
    const linkedItems = [{ provider: 'gitlab' as const, type: 'mr' as const, number: 12 }]
    await view.store
      .getState()
      .updateWorktreeMeta(id, { linkedItems }, { suppressHostedReviewRefresh: true })
    expect(saved.linkedGitLabMR).toBe(12)
    saved = { ...saved, ...now }
    if (restart) {
      view = open()
      await view.show()
    }
    view.store.getState().updateWorktreeGitIdentity(id, now, 'local')
    await new Promise((resolve) => setImmediate(resolve))
    expect(view.rows()?.[0]).toMatchObject({ ...now, linkedGitLabMR: 12 })
    expect(saved.linkedGitLabMR).toBe(12)
  }
)

/** PR 1 is linked on the branch shown; the save of PR 2 waits for `answer`. */
async function linkWhileSaving(name: string, shownBranch: string) {
  const id = `${repoId}::/repo1/${name}`
  const row = detected(name, {
    branch: `refs/heads/${shownBranch}`,
    linkedPR: 1,
    reviewLinkBranch: shownBranch
  })
  const view = windowWith(async () => [listing([row])])
  let answer!: (saved: Worktree | null) => void
  view.updateMeta.mockImplementation(({ updates }) =>
    updates.linkedPR === 2 ? new Promise((resolve) => (answer = resolve)) : Promise.resolve()
  )
  await view.show()
  view.check([row], view.rows())
  const { updateWorktreeMeta } = view.store.getState()
  const edit = (updates: Partial<Worktree>) =>
    updateWorktreeMeta(id, updates, { suppressHostedReviewRefresh: true })
  const link = () =>
    edit({
      linkedPR: 2,
      displayName: 'Named',
      comment: 'first',
      pushTarget: { remoteName: 'origin', branchName: 'two' }
    })
  const saved = { ...row, linkedPR: 2, reviewLinkBranch: 'new' }
  return { id, view, edit, link, saved, answer: (reply: Worktree | null) => answer(reply) }
}

it('never saves the push target of the review a link being saved replaces', async () => {
  const { id, view, link, saved, answer } = await linkWhileSaving('restoring', 'new')
  let found!: (base: unknown) => void
  Object.assign(window.api.worktrees, {
    resolvePrBase: () => new Promise((resolve) => (found = resolve))
  })
  const restoring = view.store.getState().ensureHostedReviewPushTarget(id)
  const linking = link()
  found({ pushTarget: { remoteName: 'origin', branchName: 'one' } })
  await restoring
  expect(view.updateMeta).toHaveBeenCalledTimes(1)
  answer(saved)
  await linking
  expect(view.rows()?.[0]).toMatchObject({ linkedPR: 2, reviewLinkBranch: 'new' })
})

it('keeps a link whose save was running when the window saw the branch switch', async () => {
  const { id, view, link, saved, answer } = await linkWhileSaving('switching', 'old')
  const linking = link()
  const now = { branch: 'refs/heads/new', head: 'bbb' }
  view.store.getState().updateWorktreeGitIdentity(id, now, 'local')
  await new Promise((resolve) => setImmediate(resolve))
  // Saving the clear would remove the new link, already on disk.
  expect(view.updateMeta).toHaveBeenCalledTimes(1)
  answer(saved)
  await linking
  expect(view.rows()?.[0]).toMatchObject({ ...now, linkedPR: 2, reviewLinkBranch: 'new' })
})

it('shows a name and comment before their link is saved, and never over newer ones', async () => {
  const { view, edit, link, saved, answer } = await linkWhileSaving('naming', 'new')
  const linking = link()
  expect(view.rows()?.[0]).toMatchObject({ displayName: 'Named', comment: 'first', linkedPR: 1 })
  await edit({ comment: 'second' })
  answer(saved)
  await linking
  expect(view.rows()?.[0]).toMatchObject({ comment: 'second', linkedPR: 2 })
})

it('reports a link the host refused and shows what was saved before', async () => {
  const { view, link, answer } = await linkWhileSaving('refused', 'new')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const before = view.rows()?.[0]
  const linking = link()
  answer(null)
  expect(await linking).toMatchObject({ ok: false })
  expect(view.rows()?.[0]).toMatchObject({
    displayName: before?.displayName,
    comment: before?.comment,
    linkedPR: 1
  })
})

// Each status poll repeats the update; a repo whose listing keeps failing must not be listed each time.
it.each([
  ['cannot be trusted', 'untrusted', async () => listing([])],
  ['is rejected', 'rejected', () => Promise.reject(new Error('listing failed'))]
])(
  'lists again only after a newer real listing when the re-read %s',
  async (_case, name, failing) => {
    const now = { branch: 'refs/heads/new', head: 'bbb' }
    const pushTarget = { remoteName: 'origin', branchName: 'old', localBranchName: 'old' }
    const stale = [1, 2, 3].map((index) =>
      detected(`${name}-${index}`, { ...now, linkedPR: 42, pushTarget })
    )
    const listDetected = vi.fn<() => Promise<DetectedWorktreeListResult>>(failing)
    const view = windowWith(async () => [listing(stale)], listDetected)
    await view.show()
    const poll = async (): Promise<void> => {
      for (const { id } of stale) {
        view.store.getState().updateWorktreeGitIdentity(id, now, 'local')
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
    for (let count = 0; count < 20; count++) {
      await poll()
    }
    expect(listDetected).toHaveBeenCalledTimes(1)
    expect(view.rows()?.map((row) => row.linkedPR)).toEqual([42, 42, 42])

    listDetected.mockImplementation(async () => listing(stale, { authoritative: true }))
    await view.store.getState().fetchWorktrees(repoId)
    await poll()
    expect(listDetected).toHaveBeenCalledTimes(3)
    expect(view.rows()?.map((row) => row.linkedPR)).toEqual([null, null, null])
  }
)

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
