// @vitest-environment happy-dom
// Opening a one-repo GitHub Tasks list may start a stopped WSL distro; a background re-run must not (E9).
import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import { runTaskPageGitHubLandingRefresh } from './task-page-github-landing-refresh-run'
import { useTaskPageGitLabLoading } from '../../gitlab/use-task-page-gitlab-loading'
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
  useAppStore.setState({
    taskOpenAct: { nonce: 0, source: 'github' },
    consumedTaskOpenActNonce: 0
  })
})

// The user entered Tasks showing this source.
const enterTasks = (source: 'github' | 'gitlab') =>
  useAppStore.setState((state) => ({
    taskOpenAct: { nonce: state.taskOpenAct.nonce + 1, source }
  }))

const wakes = () => fetchWorkItemsAcrossRepos.mock.calls.map((call) => call[4].wakeWslDistro)

// Every setter and callback the run calls is a no-op; refs and reads carry the state.
function model(
  selectedReposKey: string,
  taskSource: 'github' | 'gitlab' = 'github',
  visibleTaskProviders = ['github', 'gitlab'],
  selection: { selectedRepos?: Repo[] } = {}
): TaskPageGitHubLandingRefreshModel {
  const values: Record<string, unknown> = {
    ...refs,
    taskResumeApplied: true,
    taskSource,
    visibleTaskProviders,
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
    countWorkItemsAcrossRepos: async () => null,
    ...selection
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only the fields above; the rest are setters stubbed by the proxy.
  return new Proxy(values, {
    get: (target, key: string) => (key in target ? target[key] : () => {})
  }) as unknown as TaskPageGitHubLandingRefreshModel
}

it('wakes on opening a one-repo list and not when a background re-run rewrites its row', async () => {
  enterTasks('github')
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

it('wakes the GitHub a GitLab entry shows when a stale preflight recorded GitLab the page hides', () => {
  enterTasks('gitlab')
  runTaskPageGitHubLandingRefresh(model('repo-a', 'github', ['github']))
  expect(wakes()).toEqual([true])
})

it('reads passively when another source spent the entry before a flip into GitHub', () => {
  enterTasks('github')
  runTaskPageGitHubLandingRefresh(model('repo-a', 'gitlab'))
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  expect(wakes()).toEqual([undefined])
})

it('reads passively on a GitLab and back flap after re-entering a settled GitHub list', async () => {
  enterTasks('github')
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  await fetchWorkItemsAcrossRepos.mock.results[0]?.value
  // The user re-entered Tasks while the list was settled; no pass ran for it.
  enterTasks('github')
  runTaskPageGitHubLandingRefresh(model('repo-a', 'gitlab'))
  runTaskPageGitHubLandingRefresh(model('repo-a'))
  expect(wakes()).toEqual([true, undefined])
})

it('wakes GitHub for an entry into the GitLab the page hides, after the GitLab hooks run first', () => {
  enterTasks('gitlab')
  // The page runs the GitLab list and todos hooks before GitHub's landing pass.
  const gitlabValues: Record<string, unknown> = {
    taskSource: 'github',
    selectedRepos: [repoRow()],
    selectedReposKey: 'repo-a',
    primaryRepo: repoRow(),
    gitlabView: 'mrs',
    activeGitlabFilter: 'opened',
    gitlabMRInvolvement: null,
    appliedGitlabSearch: '',
    gitlabRefreshNonce: 0,
    gitlabItemsChangedNonce: 0,
    gitlabListQueryKey: null,
    unreachableTaskSourceHostIds: new Set(),
    unreachableTaskSourceHostKey: ''
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: off GitLab the hooks read only the values above; the rest are setters.
  const gitlabModel = new Proxy(gitlabValues, {
    get: (target, key: string) => (key in target ? target[key] : () => {})
  }) as unknown as Parameters<typeof useTaskPageGitLabLoading>[0]
  renderHook(() => useTaskPageGitLabLoading(gitlabModel))
  runTaskPageGitHubLandingRefresh(model('repo-a', 'github', ['github']))
  expect(wakes()).toEqual([true])
})

const repoB = (): Repo => ({ ...repoRow(), id: 'repo-b', path: '\\\\wsl.localhost\\Ubuntu\\b' })
const keyOf = (repos: Repo[]) => repos.map((repo) => `${repo.id}@${repo.path}`).join(',')
const listOf = (selectedRepos: Repo[]) =>
  model(keyOf(selectedRepos), 'github', ['github', 'gitlab'], { selectedRepos })

it.each([
  ['a repo removed elsewhere', [repoRow(), repoB()], [[repoB()]]],
  ['a repo path rewritten', [repoRow()], [[{ ...repoRow(), path: '\\\\wsl.localhost\\Ubuntu\\a' }]]]
])('reads passively when the repo set changes without a pick: %s', (_case, first, later) => {
  runTaskPageGitHubLandingRefresh(listOf(first))
  for (const repos of later) {
    runTaskPageGitHubLandingRefresh(listOf(repos))
  }
  expect(wakes().every((wake) => wake === undefined)).toBe(true)
})

it("wakes once for the user's pick of a one-repo list", async () => {
  runTaskPageGitHubLandingRefresh(listOf([repoRow(), repoB()]))
  await fetchWorkItemsAcrossRepos.mock.results[0]?.value
  useAppStore.getState().recordTaskRepoPick()
  runTaskPageGitHubLandingRefresh(listOf([repoB()]))
  await fetchWorkItemsAcrossRepos.mock.results[1]?.value
  runTaskPageGitHubLandingRefresh(listOf([{ ...repoB(), path: '\\\\wsl.localhost\\Debian\\b' }]))
  expect(wakes()).toEqual([undefined, true, undefined])
})
