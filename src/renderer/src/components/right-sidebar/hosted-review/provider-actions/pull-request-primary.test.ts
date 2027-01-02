import { describe, expect, it } from 'vitest'
import type { GitHubPRMergeStatePresentation } from '@/components/github/github-pr-merge-state'
import { translate } from '@/i18n/i18n'
import { resolvePullRequestPrimary, type PullRequestBlockers } from './pull-request-primary'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'

const OPEN: HostedReviewActionInfo = {
  provider: 'github',
  number: 7,
  state: 'open',
  status: 'success',
  mergeable: 'MERGEABLE'
}
const ACCESS = { canClose: true, canReopen: true, canChangeDraft: true }
const AGENT = { busy: false, run: () => {} }
const PRESENTATION: GitHubPRMergeStatePresentation = {
  label: 'Able to merge',
  tone: '',
  tooltip: 'reason',
  directMergeAvailable: true,
  autoMergeAction: null
}
const MERGE: PullRequestBlockers['merge'] = {
  mergePresentation: PRESENTATION,
  mergeMethods: { defaultMethod: 'squash', methods: ['squash', 'merge', 'rebase'] },
  stackUsesMergeQueue: false,
  isStack: false,
  viewerDenied: false
}
const BLOCKERS: PullRequestBlockers = {
  merge: MERGE,
  conflicts: null,
  failingChecks: null,
  openThreads: null,
  checkedOut: true,
  canDeleteWorkspace: true,
  hasOtherOpenReview: false
}
const ALL_BLOCKED = { conflicts: AGENT, failingChecks: AGENT, openThreads: AGENT }

function resolve(
  review: Partial<HostedReviewActionInfo>,
  blockers: Partial<PullRequestBlockers> = {},
  access: Parameters<typeof resolvePullRequestPrimary>[1] = ACCESS
) {
  const primary = resolvePullRequestPrimary(
    { ...OPEN, ...review },
    access,
    { ...BLOCKERS, ...blockers },
    translate
  )
  return (
    primary && {
      label: primary.label,
      disabled: primary.disabled,
      menu: primary.menu?.map((row) => ('kind' in row ? '|' : row.label)) ?? null
    }
  )
}

const METHODS = ['Squash and merge', 'Create merge commit', 'Rebase and merge']
const STATE_ROWS = ['Convert to draft', 'Close PR']

// A wrong primary merges, closes or deletes something the person didn't choose.
describe('resolvePullRequestPrimary', () => {
  it('works through blockers in order, conflicts first', () => {
    const conflicting = { mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED' } as const
    expect(resolve(conflicting, ALL_BLOCKED)).toEqual({
      label: 'Resolve conflicts',
      disabled: false,
      menu: STATE_ROWS
    })
    const changes = { reviewDecision: 'CHANGES_REQUESTED' } as const
    const everyRow = [...METHODS, '|', ...STATE_ROWS]
    expect(resolve(changes, ALL_BLOCKED)).toMatchObject({ label: 'Fix checks', menu: everyRow })
    expect(resolve(changes, { openThreads: AGENT })).toMatchObject({
      label: 'Resolve comments',
      menu: everyRow
    })
    expect(resolve({})).toEqual({ label: 'Merge', disabled: false, menu: everyRow })
  })

  it('never offers a merge on a draft, and keeps Ready reachable behind a blocker', () => {
    expect(resolve({ state: 'draft' })).toEqual({
      label: 'Ready for review',
      disabled: false,
      menu: ['Close PR']
    })
    expect(resolve({ state: 'draft' }, { failingChecks: AGENT })).toMatchObject({
      label: 'Fix checks',
      menu: ['Ready for review', 'Close PR']
    })
  })

  it('offers workspace deletion only once no other review is open', () => {
    const deletion = { label: 'Delete Workspace', disabled: false, menu: null }
    expect(resolve({ state: 'merged' }, ALL_BLOCKED)).toEqual(deletion)
    expect(resolve({ state: 'merged' }, { hasOtherOpenReview: true })).toBeNull()
    expect(resolve({ state: 'merged' }, { canDeleteWorkspace: false })).toBeNull()
  })

  it('reopens a closed review without an arrow', () => {
    expect(resolve({ state: 'closed' }, ALL_BLOCKED)).toEqual({
      label: 'Reopen PR',
      disabled: false,
      menu: null
    })
    expect(resolve({ state: 'closed', provider: 'gitlab' })?.label).toBe('Reopen MR')
  })

  it('leaves out what the person may not do', () => {
    const none = { canClose: false, canReopen: false, canChangeDraft: false }
    expect(resolve({}, {}, none)?.menu).toEqual(METHODS)
    expect(resolve({ state: 'draft' }, {}, none)).toMatchObject({ disabled: true, menu: null })
    expect(resolve({}, { merge: { ...MERGE, viewerDenied: true } })?.menu).toEqual(STATE_ROWS)
    expect(resolve({ state: 'draft' }, {}, null)).toMatchObject({ disabled: false, menu: [] })
  })

  it('never sends an agent to a branch that is not checked out', () => {
    const elsewhere = { ...ALL_BLOCKED, checkedOut: false }
    expect(resolve({ mergeable: 'CONFLICTING' }, elsewhere)?.disabled).toBe(true)
    expect(resolve({}, elsewhere)).toMatchObject({ label: 'Fix checks', disabled: true })
  })

  it('leaves the queue only while the host allows it', () => {
    const queued = { mergeQueueRequired: true, autoMergeEnabled: true }
    const presentation = { ...PRESENTATION, directMergeAvailable: false }
    const leave = { kind: 'disable' as const, label: 'Disable auto-merge', tooltip: '' }
    const withAction = (autoMergeAction: typeof leave | null) => ({
      merge: { ...MERGE, mergePresentation: { ...presentation, autoMergeAction } }
    })
    expect(resolve(queued, withAction(leave))).toEqual({
      label: 'Leave queue',
      disabled: false,
      menu: STATE_ROWS
    })
    expect(resolve(queued, withAction(null))).toMatchObject({ label: 'Queued', disabled: true })
  })

  it('keeps Disable auto-merge reachable on conflicts only while auto-merge is on', () => {
    const disable = { kind: 'disable' as const, label: 'Disable auto-merge', tooltip: '' }
    const enable = { kind: 'enable' as const, label: 'Enable auto-merge', tooltip: '' }
    const withAutoMerge = (autoMergeAction: typeof disable | typeof enable | null) => ({
      conflicts: AGENT,
      merge: {
        ...MERGE,
        mergePresentation: { ...PRESENTATION, directMergeAvailable: false, autoMergeAction }
      }
    })
    expect(
      resolve({ mergeable: 'CONFLICTING', autoMergeEnabled: true }, withAutoMerge(disable))
    ).toEqual({
      label: 'Resolve conflicts',
      disabled: false,
      menu: ['Disable auto-merge', '|', ...STATE_ROWS]
    })
    expect(resolve({ mergeable: 'CONFLICTING' }, withAutoMerge(null))?.menu).toEqual(STATE_ROWS)
    expect(resolve({ mergeable: 'CONFLICTING' }, withAutoMerge(enable))?.menu).toEqual(STATE_ROWS)
  })

  it('keeps conflicting files and commits behind on disabled Merge when AI actions are off', () => {
    const primary = resolvePullRequestPrimary(
      { ...OPEN, mergeable: 'CONFLICTING' },
      ACCESS,
      {
        ...BLOCKERS,
        conflictSummary: {
          baseRef: 'main',
          baseCommit: 'abc1234',
          commitsBehind: 3,
          files: ['a.ts', 'b.ts']
        },
        merge: {
          ...MERGE,
          mergePresentation: {
            ...PRESENTATION,
            directMergeAvailable: false,
            tooltip: 'GitHub reports merge conflicts'
          }
        }
      },
      translate
    )
    expect(primary).toMatchObject({
      label: 'Merge',
      disabled: true,
      tooltip: ['GitHub reports merge conflicts', 'a.ts', 'b.ts', '3 commits behind']
    })
  })

  it('keeps conflicting files and commits behind on Disable auto-merge when AI actions are off', () => {
    const primary = resolvePullRequestPrimary(
      { ...OPEN, mergeable: 'CONFLICTING', autoMergeEnabled: true },
      ACCESS,
      {
        ...BLOCKERS,
        conflictSummary: {
          baseRef: 'main',
          baseCommit: 'abc1234',
          commitsBehind: 3,
          files: ['a.ts', 'b.ts']
        },
        merge: {
          ...MERGE,
          mergePresentation: {
            ...PRESENTATION,
            directMergeAvailable: false,
            autoMergeAction: {
              kind: 'disable',
              label: 'Disable auto-merge',
              tooltip: 'GitHub auto-merge is enabled for this pull request'
            }
          }
        }
      },
      translate
    )
    expect(primary).toMatchObject({
      label: 'Disable auto-merge',
      disabled: false,
      tooltip: [
        'GitHub auto-merge is enabled for this pull request',
        'a.ts',
        'b.ts',
        '3 commits behind'
      ]
    })
  })

  it('keeps conflicting files and commits behind on Ready for review for a conflicting draft when AI actions are off', () => {
    const primary = resolvePullRequestPrimary(
      { ...OPEN, state: 'draft', mergeable: 'CONFLICTING' },
      ACCESS,
      {
        ...BLOCKERS,
        conflictSummary: {
          baseRef: 'main',
          baseCommit: 'abc1234',
          commitsBehind: 3,
          files: ['a.ts', 'b.ts']
        },
        merge: {
          ...MERGE,
          mergePresentation: { ...PRESENTATION, directMergeAvailable: false }
        }
      },
      translate
    )
    expect(primary).toMatchObject({
      label: 'Ready for review',
      disabled: false,
      tooltip: ['a.ts', 'b.ts', '3 commits behind']
    })
  })

  it('keeps commits behind when no conflicting files are known', () => {
    const tooltipFor = (localMergeState?: 'clean') =>
      resolvePullRequestPrimary(
        { ...OPEN, state: 'draft', mergeable: 'CONFLICTING' },
        ACCESS,
        {
          ...BLOCKERS,
          conflictSummary: {
            baseRef: 'main',
            baseCommit: 'abc1234',
            commitsBehind: 3,
            files: [],
            localMergeState
          }
        },
        translate
      )?.tooltip
    expect(tooltipFor('clean')).toEqual([
      expect.stringContaining('local Git did not reproduce them'),
      '3 commits behind'
    ])
    expect(tooltipFor()).toEqual(['3 commits behind'])
  })

  it('separates merge methods from the auto-merge row in the merge menu', () => {
    const enable = { kind: 'enable' as const, label: 'Enable auto-merge', tooltip: 'auto' }
    expect(
      resolve(
        {},
        {
          merge: {
            ...MERGE,
            mergePresentation: {
              ...PRESENTATION,
              directMergeAvailable: false,
              autoMergeAction: enable
            }
          }
        }
      )
    ).toEqual({
      label: 'Enable auto-merge',
      disabled: false,
      menu: [...METHODS, '|', 'Enable auto-merge', '|', ...STATE_ROWS]
    })
  })
})
