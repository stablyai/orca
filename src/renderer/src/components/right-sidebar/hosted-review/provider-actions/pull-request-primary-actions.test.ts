import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { presentGitHubPRMergeState } from '@/components/github/github-pr-merge-state'
import { formatPullRequestHeaderAge } from '../../checks-panel/presentation/pull-request-sidebar-header'
import {
  canDeleteReviewWorkspace,
  selectPullRequestAiActions,
  shouldUseAutoMergePrimary
} from './HostedReviewStateActions'
import {
  PULL_REQUEST_HEADER_MAX_ACTION_CHARS,
  resolvePullRequestHeaderMergeAction
} from './use-pull-request-header-actions'

const ai = (label: string, d = false) => ({ label, busy: false, disabled: d, onClick: () => {} })

describe('PR sidebar primary actions and header age', () => {
  it('keeps one primary with conflicts first, preserves merge, labels age', () => {
    expect(selectPullRequestAiActions(ai('Resolve'), ai('Fix'), null)?.label).toBe('Resolve')
    expect(selectPullRequestAiActions(ai('Resolve', true), ai('Fix'), null)?.label).toBe('Fix')
    expect(selectPullRequestAiActions(null, ai('Fix'), ai('Address'))?.label).toBe('Fix')
    const b = { isQueueReady: false, hasAi: false, queueReq: false, pending: true }
    const s = shouldUseAutoMergePrimary
    expect(s('disable', { ...b, directOk: true })).toBe(false)
    expect(s('disable', { ...b, hasAi: true, queueReq: true, directOk: true })).toBe(false)
    expect(s('enable', { ...b, directOk: true })).toBe(true)
    expect(s('disable', { ...b, directOk: false })).toBe(true)
    const now = Date.parse('2026-12-15T12:00:00Z')
    expect(formatPullRequestHeaderAge('2026-12-15T11:59:30Z', now)).toBe('just now')
    expect(formatPullRequestHeaderAge('2026-12-15T11:31:00Z', now)).toBe('29m ago')
    expect(formatPullRequestHeaderAge('2026-12-09T12:00:00Z', now)).toBe('6d ago')
    expect(formatPullRequestHeaderAge(null, now)).toBeNull()
  })

  it('offers Delete Workspace on a merged or closed PR only for a linked workspace', () => {
    const git = { kind: 'git' as const }
    const folder = { kind: 'folder' as const }
    expect(canDeleteReviewWorkspace({ isMainWorktree: false }, git)).toBe(true)
    expect(canDeleteReviewWorkspace({ isMainWorktree: true }, git)).toBe(false)
    expect(canDeleteReviewWorkspace({ isMainWorktree: false }, folder)).toBe(false)
    expect(canDeleteReviewWorkspace({ isMainWorktree: false, taskFolderRoot: '/t' }, folder)).toBe(
      true
    )
  })

  it('keeps header merge label short across auto-merge and queue states without disabling on click', () => {
    const base = {
      merging: false,
      mergeTooltip: 'Checks pending',
      autoMergeTooltip: 'GitHub auto-merge is enabled for this pull request',
      isQueueReady: false,
      hasAiBlocker: false,
      mergeQueueRequired: false,
      hasPendingChecks: true
    }
    const enableAuto = resolvePullRequestHeaderMergeAction({
      ...base,
      directMergeAvailable: false,
      autoMergeActionKind: 'enable'
    })
    expect(enableAuto).toEqual({
      label: 'Merge',
      useAutoMerge: true,
      disabled: false,
      tooltip: 'Checks pending'
    })
    const disableAuto = resolvePullRequestHeaderMergeAction({
      ...base,
      directMergeAvailable: false,
      autoMergeActionKind: 'disable'
    })
    expect(disableAuto).toEqual({
      label: 'Merge',
      useAutoMerge: false,
      disabled: true,
      tooltip: 'GitHub auto-merge is enabled for this pull request'
    })
    expect(
      resolvePullRequestHeaderMergeAction({
        ...base,
        directMergeAvailable: true,
        autoMergeActionKind: 'disable',
        hasPendingChecks: false
      })
    ).toEqual({ label: 'Merge', useAutoMerge: false, disabled: false, tooltip: 'Checks pending' })
    expect(
      resolvePullRequestHeaderMergeAction({
        ...base,
        directMergeAvailable: false,
        autoMergeActionKind: 'enable',
        isQueueReady: true,
        mergeQueueRequired: true,
        hasPendingChecks: false
      })
    ).toEqual({ label: 'Merge', useAutoMerge: true, disabled: false, tooltip: 'Checks pending' })
    const merging = resolvePullRequestHeaderMergeAction({
      ...base,
      merging: true,
      directMergeAvailable: true,
      autoMergeActionKind: null
    })
    expect(merging.label).toBe('Merging…')

    const pr = en.pullRequestSidebar
    const hosted = en.auto.components.right.sidebar.HostedReviewActions
    const inlineLabels = [
      enableAuto.label,
      disableAuto.label,
      merging.label,
      pr.readyForReview,
      pr.leaveQueue,
      pr.queued,
      pr.addressWithAgent,
      hosted.e4aca40024,
      en.auto.components.sidebar.RemoveFolderDialog.b79b39d865
    ]
    // 280px pane - 32px px-4 = 248px; reserve 73px (#70565 + icon) + 28px (...) + 16px (two gap-2) = 131px action budget.
    const innerWidth280 = 280 - 32
    const reservedAt280 = 73 + 28 + 8 * 2
    expect(innerWidth280 - reservedAt280).toBeGreaterThanOrEqual(131)
    for (const label of inlineLabels) {
      expect(label.length).toBeLessThanOrEqual(PULL_REQUEST_HEADER_MAX_ACTION_CHARS)
    }
  })

  it('disables the header Merge item when conflicts or failing required checks block merging', () => {
    const blocked = [
      { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', checksStatus: 'success' },
      { mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', checksStatus: 'failure' }
    ] as const
    for (const state of blocked) {
      const p = presentGitHubPRMergeState({ state: 'open', reviewDecision: 'APPROVED', ...state })
      const merge = resolvePullRequestHeaderMergeAction({
        merging: false,
        directMergeAvailable: p.directMergeAvailable,
        autoMergeActionKind: p.autoMergeAction?.kind ?? null,
        mergeTooltip: p.tooltip,
        isQueueReady: false,
        hasAiBlocker: true,
        mergeQueueRequired: false,
        hasPendingChecks: false
      })
      expect(merge.disabled).toBe(true)
    }
  })
})
