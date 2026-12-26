// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTaskPageGitHubAuthorityAbsentFromLoadedItems } from '@/components/task-page/github/refresh/task-page-github-work-item-authority-refresh'
import { adoptQuietSearchFieldsForItem } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-adopt'
import { useAppStore } from '@/store/index'
import {
  clearLastConfirmedClientValues,
  getLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-confirmed-client-values'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { usePullRequestStateActions } from './pull-request-state-actions'

const mockRunPullRequestStateUpdate = vi.hoisted(() => vi.fn(async () => undefined))
const mockMergePR = vi.hoisted(() =>
  vi.fn(async (): Promise<{ ok: true; queued?: boolean }> => ({ ok: true }))
)

vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => true
}))

vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate: mockRunPullRequestStateUpdate
}))

const REPO_ID = 'repo-1'
const CACHE_KEY = 'repo-1::all'

function makePR(
  repo: string,
  state: GitHubWorkItem['state'] = 'open',
  hosts = { web: 'github.com', api: 'github.com' }
): GitHubWorkItem {
  return {
    id: 'pr:42',
    type: 'pr',
    number: 42,
    title: `org/${repo} PR 42`,
    state,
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

function heldState(repo: string): unknown {
  return getLastConfirmedClientValue(null, REPO_ID, 'pr:42', 'state', {
    owner: 'org',
    repo,
    host: 'github.com'
  })
}

function renderActions(item: GitHubWorkItem) {
  const onMutated = vi.fn()
  const { result } = renderHook(() =>
    usePullRequestStateActions({
      item,
      headSha: 'abc123',
      verdictReady: true,
      repoPath: '/repo',
      repoId: REPO_ID,
      projectOrigin: undefined,
      localState: item.state,
      onStateChange: vi.fn(),
      announce: vi.fn(),
      onMutated
    })
  )
  return { actions: result.current, onMutated }
}

function adoptSearchState(item: GitHubWorkItem, state: GitHubWorkItem['state']): void {
  adoptQuietSearchFieldsForItem({
    item,
    serverItem: { ...item, state },
    sourceScope: null,
    queryKey: 'query',
    fetchStartedAtGeneration: Number.MAX_SAFE_INTEGER,
    patchWorkItem: useAppStore.getState().patchWorkItem
  })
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
    clearLastConfirmedClientValues()
    vi.clearAllMocks()
  })

  it.each([
    { write: 'close', state: 'closed' },
    { write: 'merge', state: 'merged' }
  ] as const)('holds a $write only for the matching fork PR', async ({ write, state }) => {
    seedRows([makePR('upstream'), makePR('fork')])
    const { actions, onMutated } = renderActions(makePR('fork'))

    act(() => (write === 'close' ? actions.changeState('closed') : actions.merge('merge', false)))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open', state])
    expect(heldState('upstream')).toBeUndefined()
    expect(heldState('fork')).toBe(state)
  })

  it('patches the row when the API host differs from the web host', async () => {
    const hosts = { web: 'ghe.example.com', api: 'api.ghe.example.com' }
    seedRows([makePR('upstream', 'open', hosts), makePR('fork', 'open', hosts)])
    const { actions, onMutated } = renderActions(makePR('fork', 'open', hosts))

    act(() => actions.changeState('closed'))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open', 'closed'])
  })

  it('restores the row when GitHub rejects the close of a PR outside the loaded pages', async () => {
    mockRunPullRequestStateUpdate.mockImplementationOnce(async () => {
      clearTaskPageGitHubAuthorityAbsentFromLoadedItems(new Set())
      throw new Error('rejected')
    })
    seedRows([makePR('fork')])
    const { actions, onMutated } = renderActions(makePR('fork'))

    act(() => actions.changeState('closed'))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    expect(rowStates()).toEqual(['open'])
    expect(heldState('fork')).toBeUndefined()
  })

  it('follows search to open after a merge is only queued', async () => {
    mockMergePR.mockResolvedValueOnce({ ok: true, queued: true })
    const pr = makePR('fork')
    seedRows([pr])
    const { actions, onMutated } = renderActions(pr)

    act(() => actions.merge('merge', false))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))
    adoptSearchState(pr, 'open')

    expect(rowStates()).toEqual(['open'])
    expect(heldState('fork')).toBeUndefined()
  })

  it('keeps a reopened draft through a lagging search, then follows GitHub to draft', async () => {
    const closed = makePR('fork', 'closed')
    seedRows([closed])
    const { actions, onMutated } = renderActions(closed)

    act(() => actions.changeState('open'))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    adoptSearchState(closed, 'closed')
    expect(rowStates()).toEqual(['open'])

    adoptSearchState(closed, 'draft')
    expect(rowStates()).toEqual(['draft'])
    expect(heldState('fork')).toBeUndefined()
  })
})
