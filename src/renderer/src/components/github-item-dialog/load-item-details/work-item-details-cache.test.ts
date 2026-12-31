import { afterEach, describe, expect, it } from 'vitest'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import { getCheckDetailsPromptKey } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import {
  beginGitHubChecksTabDetails,
  createGitHubChecksTabState,
  settleGitHubChecksTabDetails
} from '@/components/github/github-checks-tab-state'
import { getCheckDetailsKey as getPRKey } from '@/components/github/pr-check-presentation'
import { getCheckDetailsKey as getSidebarKey } from '@/components/right-sidebar/checks-panel/presentation/check-details-model'
import { buildCheckRunDetailsTabId } from '@/store/slices/editor/checks/check-run-details-tab'
import {
  patchCachedPRChecks,
  patchCachedWorkItemBody,
  workItemDetailsCache
} from './work-item-details-cache'
import {
  ensureWorkItemDetailsFetch,
  startWorkItemDetailsFetch
} from './work-item-details-fetch-settle'

const KEY = 'repo-1\0/repo\0auto\0pr\x007'

function prDetails(body: string): GitHubWorkItemDetails {
  const item: GitHubWorkItem = {
    id: 'pr:7',
    repoId: 'repo-1',
    type: 'pr',
    number: 7,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/stablyai/orca/pull/7',
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: 'octocat'
  }
  return { item, body, comments: [] }
}

describe('patchCachedWorkItemBody', () => {
  afterEach(() => workItemDetailsCache.clear())

  it('keeps a saved PR description when a read started before the save settles after it', async () => {
    await startWorkItemDetailsFetch(KEY, async () => prDetails('old')).settled
    let answerStaleRead = (_details: GitHubWorkItemDetails): void => {}
    const stale = startWorkItemDetailsFetch(
      KEY,
      () => new Promise<GitHubWorkItemDetails>((resolve) => (answerStaleRead = resolve))
    )
    await Promise.resolve()

    patchCachedWorkItemBody(KEY, 'new')
    answerStaleRead(prDetails('old'))
    await stale.settled

    expect(workItemDetailsCache.get(KEY)?.details?.body).toBe('new')
    // The retired read is replaced even though the entry is still within its freshness window.
    ensureWorkItemDetailsFetch(KEY, async () => prDetails('new'))
    expect(workItemDetailsCache.get(KEY)?.pending).toBeDefined()
  })
})

describe('workflow jobs without check run IDs', () => {
  const run = 'https://github.com/stablyai/orca/actions/runs/1234'
  const first: PRCheckDetail = {
    workflowRunId: 1234,
    name: 'test',
    url: `${run}/job/567`,
    status: 'completed',
    conclusion: 'failure'
  }

  function details(check: PRCheckDetail, summary: string): PRCheckRunDetails {
    return {
      ...check,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: null,
      summary,
      text: null,
      annotations: [],
      jobs: []
    }
  }

  it.each([
    { difference: 'URL', second: { ...first, url: `${run}/job/568` } },
    { difference: 'name', second: { ...first, name: 'lint' } }
  ])(
    'keeps out-of-order results and tabs separate when only the $difference differs',
    ({ second }) => {
      const firstKey = getPRKey(first)
      const secondKey = getPRKey(second)
      let state = createGitHubChecksTabState([first, second], KEY)
      state = beginGitHubChecksTabDetails(state, firstKey, 1)
      state = beginGitHubChecksTabDetails(state, secondKey, 2)
      state = settleGitHubChecksTabDetails(state, secondKey, 2, {
        loading: false,
        details: details(second, 'second result'),
        error: null
      })
      state = settleGitHubChecksTabDetails(state, firstKey, 1, {
        loading: false,
        details: details(first, 'first result'),
        error: null
      })

      expect(state.detailsByCheckKey[firstKey].details?.summary).toBe('first result')
      expect(state.detailsByCheckKey[secondKey].details?.summary).toBe('second result')
      expect(buildCheckRunDetailsTabId('wt', first)).not.toBe(
        buildCheckRunDetailsTabId('wt', second)
      )
      expect(getSidebarKey(KEY, first, 0)).not.toBe(getSidebarKey(KEY, second, 0))
      expect(getCheckDetailsPromptKey(first, 0)).not.toBe(getCheckDetailsPromptKey(second, 0))
    }
  )
})

describe('patchCachedPRChecks', () => {
  afterEach(() => workItemDetailsCache.clear())

  it('keeps a refreshed PR state when a read started before the refresh settles after it', async () => {
    const draft = prDetails('body')
    draft.item = { ...draft.item, state: 'draft', headSha: 'head-1' }
    await startWorkItemDetailsFetch(KEY, async () => draft).settled
    let answerStaleRead = (_details: GitHubWorkItemDetails): void => {}
    const stale = startWorkItemDetailsFetch(
      KEY,
      () => new Promise<GitHubWorkItemDetails>((resolve) => (answerStaleRead = resolve))
    )
    await Promise.resolve()

    patchCachedPRChecks(KEY, [], {
      ...draft.item,
      repoId: 'repo-1',
      state: 'open',
      checksSummary: summarizeProviderChecks([])
    })
    answerStaleRead(draft)
    await stale.settled

    expect(workItemDetailsCache.get(KEY)?.details?.item.state).toBe('open')
    ensureWorkItemDetailsFetch(KEY, async () => draft)
    expect(workItemDetailsCache.get(KEY)?.pending).toBeDefined()
  })
})
