// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reapplyPendingTaskPageGitHubMutationsToCache } from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-pages'
import { clearLastConfirmedClientValues } from '@/store/github/task-records/task-page-github-confirmed-client-values'
import { useAppStore } from '@/store/index'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { PullRequestPageProjectOrigin } from '../page-types'
import { usePullRequestStateActions } from './pull-request-state-actions'

const mockMergePR = vi.hoisted(() =>
  vi.fn(async (): Promise<{ ok: true; queued?: boolean }> => ({ ok: true }))
)

vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => true
}))

vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate: async () => undefined
}))

const REPO_ID = 'repo-1'
const CACHE_KEY = 'repo-1::all'

function makePR(repo: string, hosts = { web: 'github.com', api: 'github.com' }): GitHubWorkItem {
  return {
    id: 'pr:42',
    type: 'pr',
    number: 42,
    title: `org/${repo} PR 42`,
    state: 'open',
    url: `https://${hosts.web}/org/${repo}/pull/42`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: null,
    repoId: REPO_ID,
    headSha: 'abc123',
    prRepo: { owner: 'org', repo, host: hosts.api }
  }
}

function seedRows(rows: GitHubWorkItem[]): void {
  useAppStore.setState({ workItemsCache: { [CACHE_KEY]: { data: rows, fetchedAt: 0 } } })
}

function rowStates(): GitHubWorkItem['state'][] {
  return (useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []).map((row) => row.state)
}

function renderActions(item: GitHubWorkItem, projectOrigin?: PullRequestPageProjectOrigin) {
  const onMutated = vi.fn()
  const { result } = renderHook(() =>
    usePullRequestStateActions({
      item,
      headSha: 'abc123',
      verdictReady: true,
      repoPath: '/repo',
      repoId: REPO_ID,
      projectOrigin,
      localState: item.state,
      onStateChange: vi.fn(),
      announce: vi.fn(),
      onMutated
    })
  )
  return { actions: result.current, onMutated }
}

describe('pull request page state writes', () => {
  beforeEach(() => {
    clearLastConfirmedClientValues()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { gh: { mergePR: mockMergePR } }
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it.each([
    { write: 'close', state: 'closed' },
    { write: 'merge', state: 'merged' }
  ] as const)('patches a $write only onto the matching fork PR', async ({ write, state }) => {
    seedRows([makePR('upstream'), makePR('fork')])
    const { actions, onMutated } = renderActions(makePR('fork'))

    act(() => (write === 'close' ? actions.changeState('closed') : actions.merge('merge', false)))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open', state])
  })

  it('patches the row when the API host differs from the web host', async () => {
    const hosts = { web: 'ghe.example.com', api: 'api.ghe.example.com' }
    seedRows([makePR('upstream', hosts), makePR('fork', hosts)])
    const { actions, onMutated } = renderActions(makePR('fork', hosts))

    act(() => actions.changeState('closed'))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open', 'closed'])
  })

  it('keeps the row open after a merge is only queued', async () => {
    mockMergePR.mockResolvedValueOnce({ ok: true, queued: true })
    seedRows([makePR('fork')])
    const { actions, onMutated } = renderActions(makePR('fork'))

    act(() => actions.merge('merge', false))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open'])
  })

  it('keeps a PR closed from a Project closed when the Tasks search still lists it open', async () => {
    const staleRows = [makePR('upstream'), makePR('fork')]
    seedRows(staleRows)
    const { actions, onMutated } = renderActions(makePR('fork'), {
      owner: 'org',
      repo: 'fork',
      number: 42,
      type: 'pr',
      projectId: 'project-1',
      cacheKey: 'project-1',
      projectItemId: 'item-1'
    })

    act(() => actions.changeState('closed'))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))
    seedRows(staleRows)
    reapplyPendingTaskPageGitHubMutationsToCache({
      items: staleRows,
      patchWorkItem: useAppStore.getState().patchWorkItem
    })

    expect(rowStates()).toEqual(['open', 'closed'])
  })
})
