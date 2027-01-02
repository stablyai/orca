import { afterEach, expect, it, vi } from 'vitest'
import type { DetectedWorktree, DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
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
  const updateMeta = vi.fn(async (_args: { updates: Partial<Worktree> }): Promise<void> => {})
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

/** Git has `branch` checked out; the window's row and the saved row start on `old`. */
async function laggingWindow(name: string, before: Partial<Worktree> = {}, branch = 'new') {
  const id = `${repoId}::/repo1/${name}`
  let disk = detected(name, { branch: 'refs/heads/old', head: 'aaa', ...before })
  let checkedOut = branch
  const scanOf = () => ({ branch: `refs/heads/${checkedOut}`, head: checkedOut })
  const scan = () => ({ ...disk, ...scanOf() })
  const open = async () => {
    const view = windowWith(
      async () => [listing([disk])],
      async () => listing([scan()], { authoritative: true })
    )
    view.updateMeta.mockImplementation(async ({ updates }) => {
      disk = { ...disk, ...normalizeWorkspaceAttachmentUpdate(disk, updates) }
    })
    const history = vi.fn(async (): Promise<unknown> => headOn(branch))
    Object.assign(window.api, { git: { history } })
    await view.show()
    return { ...view, history }
  }
  const view = await open()
  view.check([disk], view.rows())
  type Edit = Parameters<ReturnType<typeof view.store.getState>['updateWorktreeMeta']>
  return {
    id,
    view,
    open,
    disk: () => disk,
    /** Removes the workspace and makes another at its path, as the window then lists it. */
    replace: () => {
      checkedOut = 'old'
      disk = { ...detected(name, theirs), ...scanOf() }
      view.check([disk], view.rows())
    },
    link: (updates: Edit[1], options: Edit[2] = {}) =>
      view.store
        .getState()
        .updateWorktreeMeta(id, updates, { ...options, suppressHostedReviewRefresh: true }),
    gitSays: async (on: string, shownIn = view) => {
      checkedOut = on
      disk = scan()
      const now = { branch: disk.branch, head: on }
      shownIn.store.getState().updateWorktreeGitIdentity(id, now, 'local')
      await settled()
    }
  }
}
type HostSave = Partial<Worktree> & { linkedOnBranch?: string }
const settled = () => new Promise((resolve) => setImmediate(resolve))
const headOn = (branch: string) => ({
  currentRef: { id: `refs/heads/${branch}`, name: branch, category: 'branches', revision: branch }
})
const theirs = { instanceId: 'second', comment: 'theirs', linkedPR: 9, reviewLinkBranch: 'old' }
const oldReview = {
  linkedPR: 1,
  reviewLinkBranch: 'old',
  pushTarget: { remoteName: 'origin', branchName: 'one', localBranchName: 'old' }
}

it.each([
  ['github', 'pr', 'linkedPR'],
  ['gitlab', 'mr', 'linkedGitLabMR'],
  ['bitbucket', 'pr', 'linkedBitbucketPR'],
  ['azure-devops', 'pr', 'linkedAzureDevOpsPR'],
  ['gitea', 'pr', 'linkedGiteaPR']
] as const)(
  'keeps a %s review linked before the window saw its branch, live and after a restart',
  async (provider, type, slot) => {
    const old = { provider: 'github' as const, type: 'pr' as const, number: 1 }
    const lag = await laggingWindow(`lag-${provider}`, oldReview)
    await lag.link({ linkedItems: [old, { provider, type, number: 12 }] })
    await lag.gitSays('new')
    const kept = { [slot]: 12, reviewLinkBranch: 'new', pushTarget: undefined }
    expect(lag.view.rows()?.[0]).toMatchObject({ branch: 'refs/heads/new', ...kept })
    expect(lag.disk()).toMatchObject(kept)
    const reopened = await lag.open()
    await lag.gitSays('new', reopened)
    expect(reopened.rows()?.[0]).toMatchObject(kept)
    await lag.gitSays('other', reopened)
    expect(lag.disk()[slot]).toBeNull()
  }
)

it('saves the looked-up push target for the branch Git has', async () => {
  const lag = await laggingWindow('lag-target')
  const pushTarget = { remoteName: 'origin', branchName: 'two' }
  Object.assign(window.api.worktrees, { resolvePrBase: async () => ({ pushTarget }) })
  await lag.link({ linkedPR: 2 })
  await lag.gitSays('new')
  expect(lag.disk()).toMatchObject({
    linkedPR: 2,
    pushTarget: { ...pushTarget, localBranchName: 'new' }
  })
})

it.each([
  ['fails', () => Promise.reject(new Error('stopped distro'))],
  ['never answers', () => new Promise<never>(() => {})],
  ['has no branch checked out', async () => ({ currentRef: { id: 'abc', category: 'commits' } })]
])('links for the branch shown when Git %s, and lets go after a switch', async (why, read) => {
  const lag = await laggingWindow(`lag-${why}`)
  lag.view.history.mockImplementation(read)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const linking = lag.link({ linkedGitLabMR: 12 })
  await vi.advanceTimersByTimeAsync(1_000)
  await linking
  vi.useRealTimers()
  expect(lag.disk()).toMatchObject({ linkedGitLabMR: 12, reviewLinkBranch: 'old' })
  await lag.gitSays('new')
  expect(lag.disk().linkedGitLabMR).toBeNull()
})

it('gives a link to the branch Git named when another switch lands during the read', async () => {
  const lag = await laggingWindow('lag-switch')
  let answer!: (value: unknown) => void
  lag.view.history.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  const linking = lag.link({ linkedGitLabMR: 12 })
  await lag.gitSays('third')
  answer(headOn('new'))
  await linking
  expect(lag.view.rows()?.[0]?.branch).toBe('refs/heads/third')
  expect(lag.disk().reviewLinkBranch).toBe('new')
  await lag.gitSays('third')
  await vi.waitFor(() => expect(lag.disk().linkedGitLabMR).toBeNull())
})

it('leaves a created review with the branch it was created from', async () => {
  const lag = await laggingWindow('lag-created')
  await lag.gitSays('new')
  await lag.link({ linkedGitLabMR: 5 }, { reviewBranch: 'old' })
  expect(lag.disk().reviewLinkBranch).toBe('old')
  await lag.gitSays('new')
  await vi.waitFor(() => expect(lag.disk().linkedGitLabMR).toBeNull())
})

it.each(['Git', 'the provider'])(
  'saves nothing in a workspace made at the same path while %s was answering',
  async (slow) => {
    const lag = await laggingWindow(`lag-replaced-${slow}`, { instanceId: 'first' })
    const pushTarget = { remoteName: 'origin', branchName: 'two' }
    const resolvePrBase = async () => {
      lag.replace()
      return { pushTarget }
    }
    Object.assign(window.api.worktrees, { resolvePrBase })
    if (slow === 'Git') {
      lag.view.history.mockImplementation(async () => {
        lag.replace()
        return headOn('new')
      })
    }
    const link = slow === 'Git' ? { linkedGitLabMR: 12 } : { linkedPR: 2 }
    const result = await lag.link({ ...link, comment: 'mine' })
    expect(result).toEqual({ ok: false, error: 'This workspace is no longer available.' })
    await settled()
    expect(lag.disk()).toMatchObject(theirs)
    expect(lag.view.rows()?.[0]).toMatchObject(theirs)
  }
)

it('saves a pull request found in terminal output for the branch it was confirmed on', async () => {
  const lag = await laggingWindow('lag-terminal')
  const slug = { owner: 'acme', repo: 'app' }
  const url = 'https://github.com/acme/app/pull/7'
  const pull = { type: 'pr', number: 7, url, branchName: 'old', headSha: 'aaa' }
  Object.assign(window.api, { gh: { workItemByOwnerRepo: async () => pull } })
  Object.assign(window.api.worktrees, { resolvePrBase: async () => ({ error: 'offline' }) })
  lag.view.store.getState().observeTerminalGitHubPullRequestLink(lag.id, { slug, number: 7, url })
  await vi.waitFor(() => expect(lag.disk()).toMatchObject({ linkedPR: 7, reviewLinkBranch: 'old' }))
})

it('replaces a review after a switch without waiting for the provider', async () => {
  const lag = await laggingWindow('lag-replace', oldReview)
  Object.assign(window.api.worktrees, { resolvePrBase: () => new Promise<never>(() => {}) })
  await lag.link({ linkedPR: 2 })
  await settled()
  const saved = { linkedPR: 2, reviewLinkBranch: 'new', pushTarget: undefined }
  expect(lag.disk()).toMatchObject(saved)
  expect(lag.view.rows()?.[0]).toMatchObject(saved)
})

// In the other order, the paired computer would end without the new link.
it.each([
  [
    'clears the old review on a paired computer before it saves the new link',
    'new',
    'new',
    oldReview
  ],
  [
    'names the branch Git answered when the paired checkout moves before the save',
    'third',
    'new',
    {}
  ],
  ['still names that branch when the old review is cleared meanwhile', 'third', 'new', oldReview],
  ['stops an unanswered read and lets the paired computer name the branch', 'third', 'third', {}]
])('%s', async (_case, movesTo, savedFor, before) => {
  const id = `${repoId}::/repo1/paired`
  const hostId = 'runtime:paired' as const
  const answers = savedFor === 'new'
  const status = {
    runtimeId: 'paired',
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    capabilities: RUNTIME_CAPABILITIES
  }
  const shown = { hostId, branch: 'refs/heads/old', head: 'aaa' }
  const row = detected('paired', { ...shown, ...before })
  let saved = row
  const linksReceived: unknown[] = []
  const reply = (result: unknown) => ({ id: '1', ok: true, _meta: { runtimeId: 'paired' }, result })
  const call = async ({ method, params }: { method: string; params: HostSave }) => {
    if (method === 'worktree.set') {
      // Like the real host: the branch named, else the one it has checked out.
      const { linkedOnBranch = movesTo, ...updates } = params
      linksReceived.push(updates.linkedPR)
      saved = { ...saved, ...normalizeWorkspaceAttachmentUpdate(saved, updates) }
      saved.reviewLinkBranch = updates.linkedPR ? linkedOnBranch : undefined
    }
    const target = answers ? undefined : { remoteName: 'origin', branchName: 'two' }
    return reply(method === 'status.get' ? status : { pushTarget: target })
  }
  const stopRead = vi.fn()
  const subscribe = async (_read: unknown, on: { onResponse: (response: unknown) => void }) => {
    if (answers) {
      on.onResponse(reply(headOn('new')))
    }
    return { unsubscribe: stopRead }
  }
  const runtimeEnvironments = { call, subscribe, cancelSubscription: async () => {} }
  vi.stubGlobal('window', { ...globalThis.window, api: { runtimeEnvironments } })
  const store = createTestStore()
  seedStore(store, {
    repos: [{ ...TEST_REPO, executionHostId: hostId }],
    worktreesByRepo: { [repoId]: [row] }
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const linking = store
    .getState()
    .updateWorktreeMeta(id, { linkedPR: 12 }, { suppressHostedReviewRefresh: true })
  await vi.advanceTimersByTimeAsync(1_000)
  await linking
  vi.useRealTimers()
  await settled()
  expect(stopRead).toHaveBeenCalled()
  expect(linksReceived[0]).toBe(before === oldReview ? null : 12)
  expect(saved).toMatchObject({ linkedPR: 12, reviewLinkBranch: savedFor })
  // A target named for the branch shown would overrule the paired computer's own read.
  expect(saved.pushTarget ?? null).toBeNull()
  expect(selectWorktreesByRepo(store.getState())[repoId]?.[0]).toMatchObject({
    branch: answers ? 'refs/heads/new' : 'refs/heads/old',
    linkedPR: 12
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
