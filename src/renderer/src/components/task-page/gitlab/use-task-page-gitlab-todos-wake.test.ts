// @vitest-environment happy-dom
// Opening GitLab todos may start a stopped WSL distro; a rewritten repo row must not do it again (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'

const todos = vi.fn(async (_args: { wakeWslDistro?: boolean }) => [])
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ todos })
}))

import { useTaskPageGitLabTodosLoading } from './use-task-page-gitlab-todos-loading'

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

it('wakes on opening todos and not when the repo row is rewritten', async () => {
  const setters = {
    setGitlabTodos: vi.fn(),
    setGitlabTodosLoading: vi.fn(),
    setGitlabTodosError: vi.fn()
  }
  const view = renderHook(
    ({ primaryRepo }: { primaryRepo: Repo }) =>
      useTaskPageGitLabTodosLoading({
        taskSource: 'gitlab',
        gitlabView: 'todos',
        gitlabRefreshNonce: 0,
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
