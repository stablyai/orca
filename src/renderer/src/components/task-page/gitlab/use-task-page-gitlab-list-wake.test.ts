// @vitest-environment happy-dom
// Opening a one-repo GitLab list may start a stopped WSL distro; a resolved source context must not (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const listIssues = vi.fn(async (_args: { wakeWslDistro?: boolean }) => ({ items: [] }))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ listIssues })
}))
vi.mock('./use-task-page-gitlab-todos-loading', () => ({
  useTaskPageGitLabTodosLoading: () => {}
}))

import { useTaskPageGitLabLoading } from './use-task-page-gitlab-loading'

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

it('wakes on opening a one-repo list and not when its selection key is rewritten', async () => {
  const setGitlabLoading = vi.fn()
  const model = (selectedReposKey: string) => ({
    selectedRepos: [repoRow()],
    selectedReposKey,
    primaryRepo: repoRow(),
    taskSource: 'gitlab' as const,
    setGitlabItems: vi.fn(),
    setGitlabLoading,
    setGitlabError: vi.fn(),
    gitlabRefreshNonce: 0,
    gitlabView: 'issues' as const,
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
