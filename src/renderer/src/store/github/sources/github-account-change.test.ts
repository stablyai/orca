import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'

afterEach(() => vi.unstubAllGlobals())

const ALEX = { host: 'github.com', user: 'alex' }
const SAM = { host: 'github.com', user: 'sam' }
const REPO: Repo = { ...TEST_REPO, ghAccount: ALEX }
const OTHER: Repo = { ...TEST_REPO, id: 'repo2', path: '/repo2', ghAccount: ALEX }
const PR: PRInfo = {
  number: 42,
  title: 'Private work',
  state: 'open',
  url: 'https://github.com/acme/app/pull/42',
  checksStatus: 'success',
  updatedAt: '2026-12-16T10:00:00Z',
  mergeable: 'MERGEABLE',
  headSha: 'head-1'
}
const CHECKS = [{ name: 'unit', status: 'completed', conclusion: 'success', url: null }]
const COMMENTS = [
  { id: 1, author: 'alex', authorAvatarUrl: '', body: 'Private', createdAt: '', url: '' }
]
const REVIEW = { provider: 'github', number: 42, title: 'Private work', state: 'open', url: PR.url }
const ISSUE = { number: 7, title: 'Private issue', state: 'open', url: '', labels: [] }

function setup() {
  const held: PromiseWithResolvers<void>[] = []
  let holding = false
  const answer =
    <T>(value: T) =>
    async () => {
      if (holding) {
        const gate = Promise.withResolvers<void>()
        held.push(gate)
        await gate.promise
      }
      return value
    }
  vi.stubGlobal('window', {
    api: {
      repos: {
        update: async ({ repoId, updates }: { repoId: string; updates: Partial<Repo> }) => {
          const row = store.getState().repos.find((repo) => repo.id === repoId)
          return { ...row, ...updates }
        }
      },
      gh: {
        refreshPRNow: answer({ kind: 'found', pr: PR, fetchedAt: 1 }),
        prChecks: answer(CHECKS),
        prComments: answer(COMMENTS),
        issue: answer(ISSUE)
      },
      hostedReview: { forBranch: answer(REVIEW) }
    }
  })
  const store = createTestStore()
  store.setState({ repos: [REPO, OTHER] })
  const readAll = (repo: Repo) => {
    const options = { repoId: repo.id, force: true }
    const state = store.getState()
    return [
      state.fetchPRForBranch(repo.path, 'feature', options),
      state.fetchHostedReviewForBranch(repo.path, 'feature', options),
      state.fetchPRChecks(repo.path, 42, 'feature', 'head-1', null, options),
      state.fetchPRComments(repo.path, 42, options),
      state.fetchIssue(repo.path, 7, options)
    ]
  }
  const saved = (repo: Repo) => {
    const state = store.getState()
    const has = (cache: Record<string, unknown>) =>
      Object.keys(cache).some((key) => key.includes(`${repo.id}::`))
    return {
      pr: has(state.prCache),
      card: has(state.hostedReviewCache),
      checks: has(state.checksCache),
      comments: has(state.commentsCache),
      issue: has(state.issueCache)
    }
  }
  return {
    store,
    readAll,
    saved,
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      held.forEach((gate) => gate.resolve())
    },
    heldCount: () => held.length
  }
}

const ALL = { pr: true, card: true, checks: true, comments: true, issue: true }
const NONE = { pr: false, card: false, checks: false, comments: false, issue: false }

describe('changing a project’s GitHub account', () => {
  it('drops what the old account read, for that project only', async () => {
    const { store, readAll, saved } = setup()
    await Promise.all([...readAll(REPO), ...readAll(OTHER)])
    await store.getState().updateRepo(REPO.id, { displayName: 'Renamed' })
    expect(saved(REPO)).toEqual(ALL)

    expect(await store.getState().updateRepo(REPO.id, { ghAccount: SAM })).toBe(true)
    expect(saved(REPO)).toEqual(NONE)
    expect(saved(OTHER)).toEqual(ALL)
  })

  it('drops it when the change arrives from another window', async () => {
    const { store, readAll, saved } = setup()
    await Promise.all(readAll(REPO))
    store.setState({ repos: [{ ...REPO, ghAccount: SAM }, OTHER] })
    expect(saved(REPO)).toEqual(NONE)
  })

  it('does not save or return an old account reply that lands after the change', async () => {
    const { store, readAll, saved, hold, release, heldCount } = setup()
    hold()
    const late = readAll(REPO)
    await vi.waitFor(() => expect(heldCount()).toBe(5))
    await store.getState().updateRepo(REPO.id, { ghAccount: SAM })
    release()
    const [pr, , checks, comments, issue] = await Promise.all(late)
    expect({ pr, checks, comments, issue }).toEqual({
      pr: null,
      checks: [],
      comments: [],
      issue: null
    })
    expect(saved(REPO)).toEqual(NONE)
  })

  it('does not answer a read of the new account with one begun by the old account', async () => {
    const { store, readAll, saved, hold, release, heldCount } = setup()
    hold()
    const late = readAll(REPO)
    await vi.waitFor(() => expect(heldCount()).toBe(5))
    await store.getState().updateRepo(REPO.id, { ghAccount: SAM })
    const fresh = readAll(REPO)
    await vi.waitFor(() => expect(heldCount()).toBe(10))
    release()
    await Promise.all([...late, ...fresh])
    // The card's copy of the pull request may win over the lookup's when both land together.
    expect({ ...saved(REPO), pr: true }).toEqual(ALL)
  })
})
