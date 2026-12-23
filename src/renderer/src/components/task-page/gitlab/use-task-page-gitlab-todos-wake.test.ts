// @vitest-environment happy-dom
// Entering GitLab todos, or the todos tab, may start a stopped WSL distro; a launch restore or a
// rewritten repo row must not (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'

const todos = vi.fn(async (_args: { wakeWslDistro?: boolean }) => [])
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ todos })
}))

import { useAppStore } from '@/store'
import { useTaskPageGitLabTodosLoading } from './use-task-page-gitlab-todos-loading'

beforeEach(() => {
  todos.mockClear()
  useAppStore.setState({ taskOpenAct: { nonce: 0, source: 'github' }, consumedTaskOpenActNonce: 0 })
})

const setters = {
  setGitlabTodos: vi.fn(),
  setGitlabTodosLoading: vi.fn(),
  setGitlabTodosError: vi.fn()
}
const wakes = () => todos.mock.calls.map(([args]) => args.wakeWslDistro)

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

it('wakes on entering todos and not when the repo row is rewritten', async () => {
  useAppStore.setState({ taskOpenAct: { nonce: 1, source: 'gitlab' } })
  const view = renderHook(
    ({ primaryRepo }: { primaryRepo: Repo }) =>
      useTaskPageGitLabTodosLoading({
        taskSource: 'gitlab',
        gitlabView: 'todos',
        gitlabRefreshNonce: 0,
        gitlabItemsChangedNonce: 0,
        primaryRepo,
        ...setters
      }),
    { initialProps: { primaryRepo: repoRow() } }
  )
  await waitFor(() => expect(setters.setGitlabTodosLoading).toHaveBeenLastCalledWith(false))
  expect(todos.mock.calls.at(-1)?.[0].wakeWslDistro).toBe(true)

  const opened = todos.mock.calls.length
  view.rerender({ primaryRepo: repoRow() })
  await waitFor(() => expect(setters.setGitlabTodosLoading).toHaveBeenLastCalledWith(false))
  expect(todos.mock.calls.slice(opened).every(([args]) => !args.wakeWslDistro)).toBe(true)
})

const restoredInTodos: { gitlabView: 'issues' | 'todos' } = { gitlabView: 'todos' }

it('reads todos restored at launch passively, and wakes for the todos tab the user clicks', async () => {
  const view = renderHook(
    ({ gitlabView }: { gitlabView: 'issues' | 'todos' }) =>
      useTaskPageGitLabTodosLoading({
        taskSource: 'gitlab',
        gitlabView,
        gitlabRefreshNonce: 0,
        gitlabItemsChangedNonce: 0,
        primaryRepo: repoRow(),
        ...setters
      }),
    { initialProps: restoredInTodos }
  )
  await waitFor(() => expect(setters.setGitlabTodosLoading).toHaveBeenLastCalledWith(false))
  view.rerender({ gitlabView: 'issues' })
  view.rerender({ gitlabView: 'todos' })
  await waitFor(() => expect(wakes()).toEqual([undefined, true]))
})

type Source = 'github' | 'gitlab'
const enterTasks = (source: Source) =>
  useAppStore.setState((state) => ({ taskOpenAct: { nonce: state.taskOpenAct.nonce + 1, source } }))
const settled = () =>
  waitFor(() => expect(setters.setGitlabTodosLoading).toHaveBeenLastCalledWith(false))
type Props = { taskSource: Source; gitlabView: 'issues' | 'todos'; primaryRepo: Repo }
const renderTodos = (initialProps: Props) =>
  renderHook(
    (props: Props) =>
      useTaskPageGitLabTodosLoading({
        ...props,
        gitlabRefreshNonce: 0,
        gitlabItemsChangedNonce: 0,
        ...setters
      }),
    { initialProps }
  )
const otherRepo: Repo = { ...repoRow(), id: 'repo-b', path: 'C:\\src\\b' }

it('spends an entry made on settled todos when the page leaves GitLab, so the flap back stays passive', async () => {
  const props: Props = { taskSource: 'gitlab', gitlabView: 'todos', primaryRepo: repoRow() }
  const view = renderTodos(props)
  await settled()
  enterTasks('gitlab')
  view.rerender({ ...props, taskSource: 'github' })
  view.rerender(props)
  await waitFor(() => expect(wakes()).toEqual([undefined, undefined]))
})

it("keeps the entry's wake for a re-run before its todos read settles", async () => {
  enterTasks('gitlab')
  const props: Props = { taskSource: 'gitlab', gitlabView: 'todos', primaryRepo: repoRow() }
  const view = renderTodos(props)
  view.rerender({ ...props, primaryRepo: otherRepo })
  await settled()
  expect(wakes()).toEqual([true, true])
})

it('forgets the GitLab tab once the page leaves GitLab, so todos restored after read passively', async () => {
  const props: Props = { taskSource: 'gitlab', gitlabView: 'issues', primaryRepo: repoRow() }
  const view = renderTodos(props)
  view.rerender({ ...props, taskSource: 'github' })
  view.rerender({ ...props, gitlabView: 'todos' })
  await settled()
  expect(wakes()).toEqual([undefined])
})

it.each(['github', 'gitlab'] as const)(
  "leaves the user's GitHub entry for GitHub's pass on a %s page",
  async (taskSource) => {
    enterTasks('github')
    renderTodos({ taskSource, gitlabView: 'todos', primaryRepo: repoRow() })
    expect(useAppStore.getState().consumeTaskOpenAct('github')).toBe('github')
  }
)

it('ends an entry whose todos read was still pending when the page left GitLab', async () => {
  let release: () => void = () => {}
  todos.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([]))))
  enterTasks('gitlab')
  const props: Props = { taskSource: 'gitlab', gitlabView: 'todos', primaryRepo: repoRow() }
  const view = renderTodos(props)
  await waitFor(() => expect(wakes()).toEqual([true]))
  view.rerender({ ...props, taskSource: 'github' })
  release()
  view.rerender(props)
  await waitFor(() => expect(wakes()).toEqual([true, undefined]))
})

it('spends an entry into todos with no repo, so the repo arriving later reads passively', async () => {
  enterTasks('gitlab')
  // The page's primary repo is the first selected one; with none selected it is absent.
  const noRepos: Repo[] = []
  const props: Props = { taskSource: 'gitlab', gitlabView: 'todos', primaryRepo: noRepos[0] }
  const view = renderTodos(props)
  view.rerender({ ...props, primaryRepo: repoRow() })
  await settled()
  expect(wakes()).toEqual([undefined])
})
