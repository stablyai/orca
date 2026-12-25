// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import {
  clearLastConfirmedClientValues,
  getLastConfirmedClientValue
} from '@/components/task-page/github/mutations/task-page-github-confirmed-client-values'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { PRActionsPanel } from './pr-actions-panel'

const mockConfirm = vi.hoisted(() => vi.fn(async () => true))
const mockRunPullRequestStateUpdate = vi.hoisted(() => vi.fn(async () => undefined))
const mockMergePR = vi.hoisted(() => vi.fn(async () => ({ ok: true })))

vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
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
  state: GitHubWorkItem['state'] = 'open'
): GitHubWorkItem {
  return {
    id: 'pr:42',
    type: 'pr',
    number: 42,
    title: `${owner}/${repo} PR 42`,
    state,
    url: `https://github.com/${owner}/${repo}/pull/42`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: null,
    repoId: REPO_ID,
    headSha: 'abc123',
    mergeable: true,
    mergeStateStatus: 'CLEAN',
    prRepo: { owner, repo, host: 'github.com' }
  }
}

describe('PRActionsPanel ownerRepo scoping', () => {
  beforeEach(() => {
    clearLastConfirmedClientValues()
    useAppStore.setState({
      workItemsCache: {
        [CACHE_KEY]: {
          data: [makePR('org', 'upstream', 'open'), makePR('org', 'fork', 'open')],
          fetchedAt: 0,
          hasMore: false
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
    const onStateChange = vi.fn()
    const onMutated = vi.fn()

    render(
      <TooltipProvider>
        <PRActionsPanel
          item={makePR('org', 'fork', 'open')}
          headSha="abc123"
          repoPath="/repo"
          repoId={REPO_ID}
          projectOrigin={undefined}
          localState="open"
          onStateChange={onStateChange}
          onMutated={onMutated}
        />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close pull request' }))

    await waitFor(() => {
      expect(mockRunPullRequestStateUpdate).toHaveBeenCalledTimes(1)
      expect(onMutated).toHaveBeenCalledTimes(1)
    })

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached[0]?.state).toBe('open')
    expect(cached[1]?.state).toBe('closed')
    expect(
      getLastConfirmedClientValue(null, REPO_ID, 'pr:42', 'state', {
        owner: 'org',
        repo: 'upstream',
        host: 'github.com'
      })
    ).toBeUndefined()
    expect(
      getLastConfirmedClientValue(null, REPO_ID, 'pr:42', 'state', {
        owner: 'org',
        repo: 'fork',
        host: 'github.com'
      })
    ).toBe('closed')
  })

  it('merges only the matching fork PR and scopes state authority to ownerRepo', async () => {
    const onStateChange = vi.fn()
    const onMutated = vi.fn()

    render(
      <TooltipProvider>
        <PRActionsPanel
          item={makePR('org', 'fork', 'open')}
          headSha="abc123"
          repoPath="/repo"
          repoId={REPO_ID}
          projectOrigin={undefined}
          localState="open"
          onStateChange={onStateChange}
          onMutated={onMutated}
        />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Merge pull request' }))

    await waitFor(() => {
      expect(mockMergePR).toHaveBeenCalledTimes(1)
      expect(onMutated).toHaveBeenCalledTimes(1)
    })

    const cached = useAppStore.getState().workItemsCache[CACHE_KEY]?.data ?? []
    expect(cached[0]?.state).toBe('open')
    expect(cached[1]?.state).toBe('merged')
    expect(
      getLastConfirmedClientValue(null, REPO_ID, 'pr:42', 'state', {
        owner: 'org',
        repo: 'upstream',
        host: 'github.com'
      })
    ).toBeUndefined()
    expect(
      getLastConfirmedClientValue(null, REPO_ID, 'pr:42', 'state', {
        owner: 'org',
        repo: 'fork',
        host: 'github.com'
      })
    ).toBe('merged')
  })
})
