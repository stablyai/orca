import { describe, expect, it } from 'vitest'
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import {
  STATE_INFO,
  getPullRequestStateIcon,
  resolvePullRequestTabIcon
} from './pull-request-state-icon'

describe('resolvePullRequestTabIcon', () => {
  it('maps each PR state to the shared header glyph and tone', () => {
    expect(resolvePullRequestTabIcon({ state: 'open', provider: 'github' })).toEqual({
      icon: GitPullRequest,
      iconClassName: STATE_INFO.open[1],
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon({ state: 'open', provider: 'gitlab' })).toEqual({
      icon: GitMerge,
      iconClassName: STATE_INFO.open[1],
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon({ state: 'draft', provider: 'github' })).toEqual({
      icon: GitPullRequestDraft,
      iconClassName: STATE_INFO.draft[1],
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon({ state: 'merged', provider: 'github' })).toEqual({
      icon: GitMerge,
      iconClassName: STATE_INFO.merged[1],
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon({ state: 'closed', provider: 'github' })).toEqual({
      icon: GitPullRequestClosed,
      iconClassName: STATE_INFO.closed[1],
      statusIndicator: null
    })
    expect(getPullRequestStateIcon('open', 'gitlab')).toEqual([GitMerge, STATE_INFO.open[1]])
  })

  it('keeps no-PR and loading states plain gray with no status dot', () => {
    expect(resolvePullRequestTabIcon(null)).toEqual({
      icon: GitPullRequest,
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon(undefined)).toEqual({
      icon: GitPullRequest,
      statusIndicator: null
    })
    expect(resolvePullRequestTabIcon({ state: null, checksStatus: 'failure' })).toEqual({
      icon: GitPullRequest,
      statusIndicator: null
    })
  })

  it('shows a status dot only for pending or failing checks on open or draft PRs', () => {
    for (const state of ['open', 'draft'] as const) {
      expect(resolvePullRequestTabIcon({ state, checksStatus: 'pending' }).statusIndicator).toBe(
        'pending'
      )
      expect(resolvePullRequestTabIcon({ state, checksStatus: 'failure' }).statusIndicator).toBe(
        'failure'
      )
      for (const quiet of ['success', 'neutral', 'cancelled', null] as const) {
        expect(resolvePullRequestTabIcon({ state, checksStatus: quiet }).statusIndicator).toBeNull()
      }
    }
    for (const state of ['merged', 'closed'] as const) {
      for (const checksStatus of ['pending', 'failure', 'success'] as const) {
        expect(resolvePullRequestTabIcon({ state, checksStatus }).statusIndicator).toBeNull()
      }
    }
  })
})
