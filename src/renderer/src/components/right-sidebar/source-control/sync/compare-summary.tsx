import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { shortRefLabel } from '#shared/source-control/short-ref-label'
import type { GitBranchCompareSummary } from '../../../../../../shared/git/diff/git-diff-compare-types'

export type BranchCompareStatusHeadSnapshot = {
  baseRef: string
  statusHead: string | null
  worktreeId: string
}

export type BranchCompareRemoteStatusSnapshot = {
  ahead: number | null
  baseRef: string
  behind: number | null
  hasUpstream: boolean | null
  upstreamName: string | null
  worktreeId: string
}

export function shouldRefreshBranchCompareForStatusHead(
  previous: BranchCompareStatusHeadSnapshot | null,
  current: BranchCompareStatusHeadSnapshot
): boolean {
  // A first status load is not a HEAD move; the visible-entry compare already read HEAD.
  return (
    current.statusHead !== null &&
    previous !== null &&
    previous.statusHead !== null &&
    previous.worktreeId === current.worktreeId &&
    previous.baseRef === current.baseRef &&
    previous.statusHead !== current.statusHead
  )
}

export function shouldRefreshBranchCompareForRemoteStatus(
  previous: BranchCompareRemoteStatusSnapshot | null,
  current: BranchCompareRemoteStatusSnapshot
): boolean {
  // A first upstream load is not a push.
  return (
    previous !== null &&
    previous.hasUpstream !== null &&
    previous.worktreeId === current.worktreeId &&
    previous.baseRef === current.baseRef &&
    (previous.hasUpstream !== current.hasUpstream ||
      previous.upstreamName !== current.upstreamName ||
      previous.ahead !== current.ahead ||
      previous.behind !== current.behind)
  )
}

export function compareNeedsOtherBase(summary: GitBranchCompareSummary): boolean {
  return summary.status === 'no-merge-base' || summary.status === 'invalid-base'
}

export function compareUnavailableMessage(summary: GitBranchCompareSummary, t: Translate): string {
  const ref = shortRefLabel(summary.baseRef.trim())
  switch (summary.status) {
    case 'no-merge-base':
      return t(
        'auto.components.right.sidebar.SourceControl.scopeNoSharedHistory',
        'No shared history with {{ref}}',
        { ref }
      )
    case 'invalid-base':
      return t(
        'auto.components.right.sidebar.SourceControl.compareBaseNotFound',
        '{{ref}} was not found',
        { ref }
      )
    case 'unborn-head':
      return t(
        'auto.components.right.sidebar.SourceControl.compareUnbornHead',
        'This branch has no commits yet'
      )
    case 'error':
    case 'loading':
    case 'ready':
      return t(
        'auto.components.right.sidebar.SourceControl.compareUnavailableWith',
        "Can't compare with {{ref}}",
        { ref }
      )
  }
}

export function CompareUnavailable({
  summary,
  onChangeBaseRef,
  onRetry
}: {
  summary: GitBranchCompareSummary
  onChangeBaseRef: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Retrying can't fix a wrong base; refresh stays in the overflow menu.
  const needsOtherBase = compareNeedsOtherBase(summary)
  return (
    <div className="flex flex-col items-start px-3 pt-1 pb-3 text-xs">
      <div
        className="max-w-full text-muted-foreground [overflow-wrap:anywhere]"
        title={summary.status === 'error' ? summary.errorMessage : undefined}
      >
        {compareUnavailableMessage(summary, t)}
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="mt-2"
        onClick={needsOtherBase ? onChangeBaseRef : onRetry}
      >
        {needsOtherBase
          ? t('auto.components.right.sidebar.SourceControl.476b77745b', 'Change Base Ref')
          : t('auto.components.right.sidebar.SourceControl.286dbda4d6', 'Retry')}
      </Button>
    </div>
  )
}
