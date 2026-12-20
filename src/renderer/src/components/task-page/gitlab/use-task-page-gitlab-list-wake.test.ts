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
import { runTaskPageGitHubLandingRefresh } from '../github/refresh/task-page-github-landing-refresh-run'
import type { TaskPageGitHubLandingRefreshModel } from '../github/refresh/task-page-github-landing-refresh-model'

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
const model = (selectedReposKey: string, gitlabView: 'issues' | 'todos' = 'issues') => ({
  selectedRepos: [repoRow()],
  selectedReposKey,
  primaryRepo: repoRow(),
  taskSource: 'gitlab' as const,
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
