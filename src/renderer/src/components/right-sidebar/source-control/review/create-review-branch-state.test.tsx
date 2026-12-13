// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { DropdownActionInputs } from '../../../../../../shared/source-control/dropdown/source-control-dropdown-item-types'
import { localizedCreateFailure } from '../../hosted-review/provider-actions/hosted-review-create-failure-copy'
import { resolveDropdownItems } from '../panel/source-control-dropdown-items'
import { resolveBlockedCreateReviewNoticeMessage } from './source-control-create-review-blocked-action'
import { useSourceControlActionDispatch } from './use-action-dispatch'
import { runCreatePrIntentReviewStep } from './create-pr-intent-review-step'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { CreatePrIntentRunToken } from './create-pr-intent-flow'

afterEach(() => {
  cleanup()
})

const blocked = (
  blockedReason: HostedReviewCreationEligibility['blockedReason']
): HostedReviewCreationEligibility => ({
  provider: 'github',
  review: null,
  canCreate: false,
  blockedReason,
  nextAction: null,
  reviewLookupOutcome: 'not_found'
})

const upstream = (overrides: Partial<GitUpstreamStatus>): GitUpstreamStatus => ({
  hasUpstream: true,
  upstreamName: 'origin/feature',
  ahead: 0,
  behind: 0,
  ...overrides
})

// Each branch state Create PR can be clicked in, with the upstream shape and blocker main reports.
const BEHIND_ONLY = upstream({ behind: 2 })
const REBASED = upstream({ ahead: 29, behind: 1, behindCommitsArePatchEquivalent: true })
const DIVERGED = upstream({ ahead: 3, behind: 2, behindCommitsArePatchEquivalent: false })

describe('Create PR blocked notice names the action the branch needs', () => {
  it('rebased branch: points at Force Push, not sync', () => {
    expect(resolveBlockedCreateReviewNoticeMessage(blocked('needs_sync'), undefined, REBASED)).toBe(
      'Create PR failed: force push your rebased branch first, then create the pull request.'
    )
  })

  it('behind-only branch says pull first; a truly diverged one keeps Sync, its primary action', () => {
    expect(
      resolveBlockedCreateReviewNoticeMessage(blocked('needs_sync'), undefined, BEHIND_ONLY)
    ).toBe('Create PR failed: pull the latest commits first, then create the pull request.')
    expect(
      resolveBlockedCreateReviewNoticeMessage(blocked('needs_sync'), undefined, DIVERGED)
    ).toBe('Create PR failed: sync this branch before creating a pull request.')
  })

  it('a needs_sync refusal from the create call also names Force Push for a rebased branch', () => {
    expect(
      localizedCreateFailure(
        {
          ok: false,
          code: 'validation',
          error: 'Create PR failed: sync this branch before creating a pull request.',
          reason: 'needs_sync'
        },
        'github',
        REBASED
      )
    ).toBe('Create PR failed: force push your rebased branch first, then create the pull request.')
  })
})

describe('dropdown Create PR tooltip names the action the primary button offers', () => {
  const createPrTitle = (upstreamStatus: GitUpstreamStatus): string | undefined => {
    const inputs: DropdownActionInputs = {
      stagedCount: 0,
      hasUnstagedChanges: false,
      hasStageableChanges: false,
      hasPartiallyStagedChanges: false,
      hasMessage: false,
      hasUnresolvedConflicts: false,
      isCommitting: false,
      isRemoteOperationActive: false,
      upstreamStatus,
      prState: null,
      hostedReviewCreation: blocked('needs_sync'),
      branchCommitsAhead: 1
    }
    const item = resolveDropdownItems(inputs).find((entry) => entry.kind === 'create_pr')
    return item && item.kind !== 'separator' ? item.title : undefined
  }

  it('says Pull when behind, Force Push when rebased, Sync when diverged', () => {
    expect(createPrTitle(BEHIND_ONLY)).toBe('Pull first')
    expect(createPrTitle(REBASED)).toBe('Force Push first')
    expect(createPrTitle(DIVERGED)).toBe('Sync first')
  })
})

describe('clicking Create PR from the dropdown', () => {
  function renderDispatch(hostedReviewCreation: HostedReviewCreationEligibility) {
    const handleCreatePullRequest = vi.fn(async () => {})
    const runCreatePrIntent = vi.fn(async () => {})
    const runRemoteAction = vi.fn(async () => ({ status: 'ok' as const }))
    const noop = vi.fn(async () => {})
    const { result } = renderHook(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; only the Create PR dispatch fields matter here.
      useSourceControlActionDispatch({
        createPrHeaderAction: null,
        handleAbortMerge: noop,
        handleAbortRebase: noop,
        handleCommit: vi.fn(async () => true),
        handleContinueRebase: noop,
        handleCreatePullRequest,
        handleStageAllPrimary: noop,
        hostedReviewCreation,
        isCreatePrIntentInFlight: false,
        isCreatingPr: false,
        primaryAction: { kind: 'push', label: 'Force Push', title: '', disabled: false },
        prGenerating: false,
        remoteStatus: undefined,
        remoteStatusForActions: undefined,
        runCompoundCommitAction: noop,
        runCreatePrIntent,
        runRemoteAction
      } as unknown as Parameters<typeof useSourceControlActionDispatch>[0])
    )
    result.current.handleActionInvoke('create_pr')
    return { handleCreatePullRequest, runCreatePrIntent, runRemoteAction }
  }

  it('pushes then creates when only ahead, but never force pushes a rebased branch on its own', () => {
    const ahead = renderDispatch(blocked('needs_push'))
    expect(ahead.runCreatePrIntent).toHaveBeenCalledWith({ allowForcePush: false })
    expect(ahead.handleCreatePullRequest).not.toHaveBeenCalled()

    const rebased = renderDispatch(blocked('needs_sync'))
    expect(rebased.handleCreatePullRequest).toHaveBeenCalledTimes(1)
    expect(rebased.runCreatePrIntent).not.toHaveBeenCalled()
    expect(rebased.runRemoteAction).not.toHaveBeenCalled()
  })
})

describe('the push-and-create run started from an ahead-only click', () => {
  it('stops at the Force Push notice if the branch was rebased before the run read it', async () => {
    const runRemoteAction = vi.fn(async () => ({ status: 'ok' as const }))
    const createHostedReviewForCreatePrIntent = vi.fn(async () => true)
    const setCreatePrIntentNotice = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the step reads only these snapshot fields.
    const snapshot = {
      abortIfStale: () => false,
      entries: [],
      refreshIntentSnapshot: async () => true,
      upstreamStatus: REBASED
    } as unknown as CreatePrIntentRunSnapshot
    await runCreatePrIntentReviewStep({
      allowForcePush: false,
      createHostedReviewForCreatePrIntent,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by this path.
      operationTarget: {} as Parameters<typeof runCreatePrIntentReviewStep>[0]['operationTarget'],
      readHostedReviewCreationEligibilityForIntent: vi.fn(async () => blocked('needs_sync')),
      refreshBranchCompareForCreatePrIntent: vi.fn(async () => undefined),
      runRemoteAction,
      setCreatePrIntentNotice,
      snapshot,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only branch is read on this path.
      token: { branch: 'feature' } as CreatePrIntentRunToken
    })
    expect(runRemoteAction).not.toHaveBeenCalled()
    expect(createHostedReviewForCreatePrIntent).not.toHaveBeenCalled()
    expect(setCreatePrIntentNotice).toHaveBeenLastCalledWith({
      tone: 'destructive',
      message:
        'Create PR failed: force push your rebased branch first, then create the pull request.'
    })
  })
})
