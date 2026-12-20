// Opening a one-repo GitHub Tasks list may start a stopped WSL distro; a background re-run must not (E9).
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ taskListPosition: undefined, patchWorkItem: () => {} }) }
}))

import { runTaskPageGitHubLandingRefresh } from './task-page-github-landing-refresh-run'
import { armTaskPageOpenWake, disarmTaskPageOpenWake } from '@/lib/work-items/task-page-open-wake'
import type { TaskPageGitHubLandingRefreshModel } from './task-page-github-landing-refresh-model'

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

const fetchWorkItemsAcrossRepos = vi.fn(
  async (..._args: [unknown, number, number, string, { wakeWslDistro?: boolean }]) => ({
    items: [],
    failedCount: 0,
    githubUnavailable: false
  })
)

const settled: { current: string | null } = { current: null }
const refs = {
  settledLandingIntentRef: settled,
  lastFetchedNonceRef: { current: -1 },
  lastFetchedInvalidationNonceRef: { current: 0 }
}

beforeEach(() => {
  settled.current = null
  fetchWorkItemsAcrossRepos.mockClear()
  disarmTaskPageOpenWake()
})

const wakes = () => fetchWorkItemsAcrossRepos.mock.calls.map((call) => call[4].wakeWslDistro)

// Every setter and callback the run calls is a no-op; refs and reads carry the state.
function model(selectedReposKey: string): TaskPageGitHubLandingRefreshModel {
  const values: Record<string, unknown> = {
    ...refs,
    taskResumeApplied: true,
    taskSource: 'github',
    githubMode: 'items',
    selectedRepos: [repoRow()],
    selectedReposKey,
    appliedTaskSearch: '',
    taskRefreshNonce: 0,
    workItemsInvalidationNonce: 0,
    getCachedWorkItems: () => null,
    githubPerRepoPageLimit: 50,
    githubPageSize: 50,
    githubResumeContextKey: 'context',
    pagesRef: { current: [] },
    currentPageRef: { current: 0 },
    githubResumeConsumedRef: { current: true },
    githubResumeContextRef: { current: 'context' },
    pendingGithubScrollRestoreRef: { current: null },
    landingGitHubRefreshKeysRef: { current: new Set() },
    paginationGenerationRef: { current: 0 },
    hardRefreshEpochRef: { current: 0 },
    countedTotalPagesRef: { current: null },
    retryingSourceKeys: new Set(),
    githubWorkItemMutationQueryKey: 'query',
    unreachableTaskSourceHostIds: new Set(),
    fetchWorkItemsAcrossRepos,
    countWorkItemsAcrossRepos: async () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only the fields above; the rest are setters stubbed by the proxy.
  return new Proxy(values, {
    get: (target, key: string) => (key in target ? target[key] : () => {})
  }) as unknown as TaskPageGitHubLandingRefreshModel
}

it('wakes on opening a one-repo list and not when a background re-run rewrites its row', async () => {
  armTaskPageOpenWake('github')
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  // The run settles in the handler it chained first, before this await resumes.
  await fetchWorkItemsAcrossRepos.mock.results[0]?.value

  // A host probe or a resolved source context re-runs the effect with the same repo identity.
  runTaskPageGitHubLandingRefresh(model('repo-a:host-probed'))
  expect(wakes()).toEqual([true, undefined])
})

it('reads a list restored at launch passively', () => {
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  expect(wakes()).toEqual([undefined])
})

it('reads passively when a stale preflight flips the source from the GitLab the user opened', () => {
  armTaskPageOpenWake('gitlab')
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  expect(wakes()).toEqual([undefined])
})
