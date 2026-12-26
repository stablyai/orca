import { taskPageGitHubRepoKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import {
  clearLastConfirmedClientValues,
  getLastConfirmedClientValue
} from '@/store/github/task-records/task-page-github-confirmed-client-values'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { PRActionsPanel } from './pr-actions-panel'

const mockConfirm = vi.hoisted(() => vi.fn(async () => true))
const mockRunPullRequestStateUpdate = vi.hoisted(() => vi.fn(async () => undefined))
const mockMergePR = vi.hoisted(() =>
  vi.fn(async (): Promise<{ ok: true; queued?: boolean }> => ({ ok: true }))
)

vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => mockConfirm
}))

vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate: mockRunPullRequestStateUpdate
}))

vi.mock('./pr-actions-merge-menu', () => ({
  PRActionsMergeMenu: ({
    mergeDisabled,
    onMerge
  }: {
    mergeDisabled: boolean
    onMerge: (method: 'merge') => void
  }) => (
    <button type="button" disabled={mergeDisabled} onClick={() => onMerge('merge')}>
      Merge pull request
    </button>
  )
}))

const REPO_ID = 'repo-1'
const CACHE_KEY = 'repo-1::all'

function makePR(
  owner: string,
  repo: string,
  hosts = { web: 'github.com', api: 'github.com' }
): GitHubWorkItem {
  return {
    id: 'pr:42',
    type: 'pr',
    number: 42,
    title: `${owner}/${repo} PR 42`,
    state: 'open',
    url: `https://${hosts.web}/${owner}/${repo}/pull/42`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: null,
    repoId: REPO_ID,
    headSha: 'abc123',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    prRepo: { owner, repo, host: hosts.api }
  }
}

function renderPanel(item: GitHubWorkItem) {
  const onMutated = vi.fn()
  render(
    <TooltipProvider>
      <PRActionsPanel
        item={item}
        headSha="abc123"
        repoPath="/repo"
        repoId={REPO_ID}
        projectOrigin={undefined}
        localState="open"
        onStateChange={vi.fn()}
        onMutated={onMutated}
      />
    </TooltipProvider>
  )
  return onMutated
}

describe('PRActionsPanel ownerRepo scoping', () => {
  beforeEach(() => {
    clearLastConfirmedClientValues()
    useAppStore.setState({
      workItemsCache: {
        [CACHE_KEY]: {
          data: [makePR('org', 'upstream'), makePR('org', 'fork')],
          fetchedAt: 0
        }
      }
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        gh: {
          mergePR: mockMergePR
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    clearLastConfirmedClientValues()
    vi.clearAllMocks()
  })

  it('closes only the matching fork PR and scopes state authority to ownerRepo', async () => {
    const onMutated = renderPanel(makePR('org', 'fork'))

    fireEvent.click(screen.getByRole('button', { name: 'Close pull request' }))

    await waitFor(() => {
      expect(mockRunPullRequestStateUpdate).toHaveBeenCalledTimes(1)
      expect(onMutated).toHaveBeenCalledTimes(1)
    })

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached[0]?.state).toBe('open')
    expect(cached[1]?.state).toBe('closed')
    expect(
      getLastConfirmedClientValue(
        null,
        taskPageGitHubRepoKey({ repoId: REPO_ID }),
        'pr:42',
        'state',
        {
          owner: 'org',
          repo: 'upstream',
          host: 'github.com'
        }
      )
    ).toBeUndefined()
    expect(
      getLastConfirmedClientValue(
        null,
        taskPageGitHubRepoKey({ repoId: REPO_ID }),
        'pr:42',
        'state',
        {
          owner: 'org',
          repo: 'fork',
          host: 'github.com'
        }
      )
    ).toBe('closed')
  })

  it('merges only the matching fork PR and scopes state authority to ownerRepo', async () => {
    const onMutated = renderPanel(makePR('org', 'fork'))

    fireEvent.click(screen.getByRole('button', { name: 'Merge pull request' }))

    await waitFor(() => {
      expect(mockMergePR).toHaveBeenCalledTimes(1)
      expect(onMutated).toHaveBeenCalledTimes(1)
    })

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached[0]?.state).toBe('open')
    expect(cached[1]?.state).toBe('merged')
    expect(
      getLastConfirmedClientValue(
        null,
        taskPageGitHubRepoKey({ repoId: REPO_ID }),
        'pr:42',
        'state',
        {
          owner: 'org',
          repo: 'upstream',
          host: 'github.com'
        }
      )
    ).toBeUndefined()
    expect(
      getLastConfirmedClientValue(
        null,
        taskPageGitHubRepoKey({ repoId: REPO_ID }),
        'pr:42',
        'state',
        {
          owner: 'org',
          repo: 'fork',
          host: 'github.com'
        }
      )
    ).toBe('merged')
  })

  it('keeps a pull request open when GitHub only added it to the merge queue', async () => {
    mockMergePR.mockResolvedValueOnce({ ok: true, queued: true })
    const onMutated = renderPanel(makePR('org', 'fork'))

    fireEvent.click(screen.getByRole('button', { name: 'Merge pull request' }))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached.map((row) => row.state)).toEqual(['open', 'open'])
    expect(
      getLastConfirmedClientValue(
        null,
        taskPageGitHubRepoKey({ repoId: REPO_ID }),
        'pr:42',
        'state',
        {
          owner: 'org',
          repo: 'fork',
          host: 'github.com'
        }
      )
    ).toBeUndefined()
  })

  it('patches the row when the API host differs from the web host', async () => {
    const hosts = { web: 'ghe.example.com', api: 'api.ghe.example.com' }
    useAppStore.setState({
      workItemsCache: {
        [CACHE_KEY]: {
          data: [makePR('org', 'upstream', hosts), makePR('org', 'fork', hosts)],
          fetchedAt: 0
        }
      }
    })
    const onMutated = renderPanel(makePR('org', 'fork', hosts))

    fireEvent.click(screen.getByRole('button', { name: 'Close pull request' }))
    await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1))

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached.map((row) => row.state)).toEqual(['open', 'closed'])
  })
})
