// @vitest-environment happy-dom
// The user's entry into a one-repo GitLab list may start a stopped WSL distro; a launch restore, a
// stale preflight's flip into GitLab or a resolved source context must not (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const listIssues = vi.fn(async (_args: { wakeWslDistro?: boolean }) => ({ items: [] }))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ listIssues })
}))
vi.mock('./use-task-page-gitlab-todos-loading', () => ({
  useTaskPageGitLabTodosLoading: () => {}
}))

import { useAppStore } from '@/store'
import { useTaskPageGitLabLoading } from './use-task-page-gitlab-loading'
import { spendGitHubLandingEntry } from '../github/refresh/task-page-github-landing-wake'
import { runTaskPageGitHubLandingRefresh } from '../github/refresh/task-page-github-landing-refresh-run'
import type { TaskPageGitHubLandingRefreshModel } from '../github/refresh/task-page-github-landing-refresh-model'
import type { TaskPageProviderMetadataModel } from '../use-task-page-provider-metadata'

beforeEach(() => {
  listIssues.mockClear()
  useAppStore.setState({ taskOpenAct: { nonce: 0, source: 'github' }, consumedTaskOpenActNonce: 0 })
})

const enterTasks = (source: 'github' | 'gitlab') =>
  useAppStore.setState((state) => ({ taskOpenAct: { nonce: state.taskOpenAct.nonce + 1, source } }))

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

const setGitlabLoading = vi.fn()
const noLabels: string[] = []
type Source = TaskPageProviderMetadataModel['taskSource']
const model = (
  selectedReposKey: string,
  gitlabView: 'issues' | 'todos' = 'issues',
  taskSource: Source = 'gitlab',
  gitlabLabels = noLabels
) => ({
  selectedRepos: [repoRow()],
  selectedReposKey,
  primaryRepo: repoRow(),
  taskSource,
  visibleTaskProviders: taskSource === 'gitlab' ? ['github', 'gitlab'] : ['github'],
  setGitlabItems: vi.fn(),
  setGitlabLoading,
  setGitlabError: vi.fn(),
  gitlabRefreshNonce: 0,
  gitlabView,
  setGitlabTodos: vi.fn(),
  setGitlabTodosLoading: vi.fn(),
  setGitlabTodosError: vi.fn(),
  activeGitlabFilter: 'opened' as const,
  gitlabMRInvolvement: null,
  appliedGitlabSearch: '',
  gitlabLabels,
  gitlabItems: [],
  gitlabError: null,
  gitlabLoading: false,
  displayedGitLabItems: [],
  gitlabListQueryKey: null,
  setGitlabListQueryKey: vi.fn(),
  unreachableTaskSourceHostIds: new Set<ExecutionHostId>(),
  unreachableTaskSourceHostKey: '',
  recheckUnreachableTaskSourceHosts: vi.fn()
})

it('wakes on entering a one-repo list and not when its selection key is rewritten', async () => {
  enterTasks('gitlab')
  const view = renderHook(({ key }: { key: string }) => useTaskPageGitLabLoading(model(key)), {
    initialProps: { key: 'repo-a' }
  })
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  expect(listIssues.mock.calls.at(-1)?.[0].wakeWslDistro).toBe(true)

  const opened = listIssues.mock.calls.length
  view.rerender({ key: 'repo-a:github-context-resolved' })
  await waitFor(() => expect(listIssues.mock.calls.length).toBeGreaterThan(opened))
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  expect(listIssues.mock.calls.slice(opened).every(([args]) => !args.wakeWslDistro)).toBe(true)
})

it('wakes a list restored at launch once the user picks a label', async () => {
  const picked = ['bug']
  const view = renderHook(
    ({ labels }) => useTaskPageGitLabLoading(model('repo-a', 'issues', 'gitlab', labels)),
    { initialProps: { labels: noLabels } }
  )
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  view.rerender({ labels: picked })
  await waitFor(() => expect(listIssues).toHaveBeenCalledTimes(2))
  expect(listIssues.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([undefined, true])
})

it.each([
  ['restored at launch', null],
  ['flipped in by a stale preflight from the GitHub the user entered', 'github' as const]
])('reads a list %s passively', async (_case, entered) => {
  if (entered) {
    enterTasks(entered)
  }
  renderHook(() => useTaskPageGitLabLoading(model('repo-a')))
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  expect(listIssues.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([undefined])
})

const inTodos: { gitlabView: 'issues' | 'todos' } = { gitlabView: 'todos' }

it('wakes the list the user clicks back to from todos, with no entry pending', async () => {
  const view = renderHook(
    ({ gitlabView }) => useTaskPageGitLabLoading(model('repo-a', gitlabView)),
    {
      initialProps: inTodos
    }
  )
  view.rerender({ gitlabView: 'issues' })
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  expect(listIssues.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([true])
})

it("wakes the GitLab list the user entered after Tasks' GitHub pass ran first", async () => {
  enterTasks('gitlab')
  // The page's GitHub landing pass, on a GitLab page; every value it reads before returning is here.
  const githubPass = new Proxy<Record<string, unknown>>(
    {
      taskResumeApplied: true,
      taskSource: 'gitlab',
      visibleTaskProviders: ['github', 'gitlab'],
      githubMode: 'items',
      selectedRepos: [repoRow()],
      settledLandingIntentRef: { current: null },
      retryingSourceKeys: new Set()
    },
    { get: (target, key: string) => (key in target ? target[key] : () => {}) }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pass returns at the non-GitHub branch, after reading only the fields above.
  runTaskPageGitHubLandingRefresh(githubPass as unknown as TaskPageGitHubLandingRefreshModel)
  renderHook(() => useTaskPageGitLabLoading(model('repo-a')))
  await waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
  expect(listIssues.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([true])
})

const wakes = () => listIssues.mock.calls.map(([args]) => args.wakeWslDistro)
const settled = () => waitFor(() => expect(setGitlabLoading).toHaveBeenLastCalledWith(false))
const atSource = (taskSource: Source) => ({ taskSource })

it('spends an entry made on a settled list when the page leaves GitLab, so the flap back stays passive', async () => {
  const view = renderHook(
    ({ taskSource }: { taskSource: Source }) =>
      useTaskPageGitLabLoading(model('repo-a', 'issues', taskSource)),
    { initialProps: atSource('gitlab') }
  )
  await settled()
  enterTasks('gitlab')
  view.rerender(atSource('github'))
  view.rerender(atSource('gitlab'))
  await waitFor(() => expect(wakes()).toEqual([undefined, undefined]))
})

it('spends an entry re-made on a settled list when a background flap hides GitLab', async () => {
  const view = renderHook(
    ({ taskSource }: { taskSource: Source }) =>
      useTaskPageGitLabLoading(model('repo-a', 'issues', taskSource)),
    { initialProps: atSource('gitlab') }
  )
  await settled()
  enterTasks('gitlab')
  view.rerender(atSource('github'))
  // The page's GitHub landing pass on the GitHub-only page the flap shows.
  expect(spendGitHubLandingEntry(['github'])).toBeNull()
})

it('wakes an entry made after leaving GitLab, though the list settled before', async () => {
  enterTasks('gitlab')
  const view = renderHook(
    ({ taskSource }: { taskSource: Source }) =>
      useTaskPageGitLabLoading(model('repo-a', 'issues', taskSource)),
    { initialProps: atSource('gitlab') }
  )
  await settled()
  view.rerender(atSource('github'))
  enterTasks('gitlab')
  view.rerender(atSource('gitlab'))
  await waitFor(() => expect(wakes()).toEqual([true, true]))
})

it("keeps the entry's wake for a re-run before its read settles", async () => {
  enterTasks('gitlab')
  const view = renderHook(({ key }: { key: string }) => useTaskPageGitLabLoading(model(key)), {
    initialProps: { key: 'repo-a' }
  })
  view.rerender({ key: 'repo-a:github-context-resolved' })
  await settled()
  expect(wakes()).toEqual([true, true])
})

it.each(['github', 'gitlab'] as const)(
  "leaves the user's GitHub entry for GitHub's pass on a %s page",
  async (taskSource) => {
    enterTasks('github')
    renderHook(() => useTaskPageGitLabLoading(model('repo-a', 'issues', taskSource)))
    expect(useAppStore.getState().consumeTaskOpenAct('github')).toBe('github')
  }
)

it('ends an entry whose read was still pending when the page left GitLab', async () => {
  let release: () => void = () => {}
  listIssues.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve({ items: [] })))
  )
  enterTasks('gitlab')
  const view = renderHook(
    ({ taskSource }: { taskSource: Source }) =>
      useTaskPageGitLabLoading(model('repo-a', 'issues', taskSource)),
    { initialProps: atSource('gitlab') }
  )
  await waitFor(() => expect(wakes()).toEqual([true]))
  view.rerender(atSource('github'))
  release()
  view.rerender(atSource('gitlab'))
  await waitFor(() => expect(wakes()).toEqual([true, undefined]))
})

const noRepos: { repos: Repo[] } = { repos: [] }

it('spends an entry made with no repos, so a repo arriving later reads passively', async () => {
  enterTasks('gitlab')
  const view = renderHook(
    ({ repos }: { repos: Repo[] }) =>
      useTaskPageGitLabLoading({ ...model(repos.length ? 'repo-a' : ''), selectedRepos: repos }),
    { initialProps: noRepos }
  )
  view.rerender({ repos: [repoRow()] })
  await settled()
  expect(wakes()).toEqual([undefined])
})

const repoB = (): Repo => ({ ...repoRow(), id: 'repo-b', path: '\\\\wsl.localhost\\Ubuntu\\b' })
const useList = ({ repos }: { repos: Repo[] }) =>
  useTaskPageGitLabLoading({
    ...model(repos.map((repo) => `${repo.id}@${repo.path}`).join(',')),
    selectedRepos: repos
  })
const pathRewritten = { ...repoRow(), path: '\\\\wsl.localhost\\Ubuntu\\a' }

it.each([
  ['a repo removed elsewhere', [repoRow(), repoB()], [[repoB()]]],
  ['a repo path rewritten', [repoRow()], [[pathRewritten]]],
  ['the only repo removed, then another added', [repoRow()], [[], [repoB()]]]
])('reads passively when the repo set changes without a pick: %s', async (_case, first, later) => {
  const view = renderHook(useList, { initialProps: { repos: first } })
  await settled()
  for (const repos of later) {
    view.rerender({ repos })
  }
  await waitFor(() => expect(listIssues.mock.calls.length).toBe(first.length + 1))
  await settled()
  expect(wakes().every((wake) => wake === undefined)).toBe(true)
})

it("wakes once for the user's pick of a one-repo list", async () => {
  const view = renderHook(useList, { initialProps: { repos: [repoRow(), repoB()] } })
  await settled()
  useAppStore.getState().recordTaskRepoPick()
  view.rerender({ repos: [repoB()] })
  await waitFor(() => expect(listIssues.mock.calls.length).toBe(3))
  await settled()
  view.rerender({ repos: [{ ...repoB(), path: '\\\\wsl.localhost\\Debian\\b' }] })
  await waitFor(() => expect(listIssues.mock.calls.length).toBe(4))
  await settled()
  expect(wakes()).toEqual([undefined, undefined, true, undefined])
})
