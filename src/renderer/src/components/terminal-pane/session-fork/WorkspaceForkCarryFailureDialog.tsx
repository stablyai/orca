import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkspaceForkCarryDecision } from './workspace-agent-fork'
import type { WorkspaceForkCarryFailure } from './workspace-fork-git'

function describeReason(reason: WorkspaceForkCarryFailure['reason'], t: Translate): string {
  switch (reason) {
    case 'outcome_unknown':
      return t(
        'components.agentSessionFork.carryOutcomeUnknown',
        'The host has not confirmed the copy, so it may still be adding files.'
      )
    case 'result_lost':
      return t(
        'components.agentSessionFork.carryResultLost',
        'The host is not running this copy and has no result for it. Review the workspace before opening it.'
      )
    case 'partially_applied':
      return t(
        'components.agentSessionFork.carryUncertain',
        'Copying stopped partway. Review the changes in the workspace before opening it.'
      )
    case 'base_mismatch':
      return t(
        'components.agentSessionFork.carryBaseChanged',
        'The source moved to a different commit.'
      )
    case 'target_dirty':
      return t(
        'components.agentSessionFork.carryCollision',
        'The new workspace already contains changes, or files at the same paths.'
      )
    case 'too_large':
      return t(
        'components.agentSessionFork.carryTooLarge',
        'There are too many untracked files, or they exceed 200 MB.'
      )
    case 'source_snapshot_failed':
      return t(
        'components.agentSessionFork.carrySourceSnapshotFailed',
        'Git could not capture the source changes.'
      )
    case 'worktree_unavailable':
      return t(
        'components.agentSessionFork.carryWorktreeUnavailable',
        'The host could not open both worktrees in the same repository.'
      )
    case 'apply_failed':
      return t(
        'components.agentSessionFork.carryFailed',
        'The uncommitted changes could not be copied.'
      )
  }
}

export function WorkspaceForkCarryFailureDialog({
  failure,
  hostStartsSetup,
  onDecide
}: {
  failure: WorkspaceForkCarryFailure
  /** A paired host starts setup when it creates the workspace, before the copy. */
  hostStartsSetup: boolean
  onDecide: (decision: WorkspaceForkCarryDecision) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Opening starts setup and the agent, so it waits until the host says the copy ended.
  const unconfirmed = failure.reason === 'outcome_unknown'
  const needsReview = failure.reason === 'partially_applied' || failure.reason === 'result_lost'
  const canRetry = !needsReview && failure.reason !== 'base_mismatch'
  return (
    <Dialog open onOpenChange={(open) => !open && onDecide('stop')}>
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>
            {unconfirmed
              ? t('components.agentSessionFork.carryUnconfirmedTitle', 'Copy not confirmed')
              : needsReview
                ? t('components.agentSessionFork.carryReviewTitle', 'Check the copied changes')
                : t('components.agentSessionFork.carryFailedTitle', 'Changes were not copied')}
          </DialogTitle>
          <DialogDescription>{describeReason(failure.reason, t)}</DialogDescription>
        </DialogHeader>
        {failure.detail ? (
          <pre className="scrollbar-sleek max-h-40 overflow-auto rounded-md border border-border/60 bg-muted/40 p-3 font-mono text-[11px] leading-4 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
            {failure.detail}
          </pre>
        ) : null}
        <p className="text-sm">
          {hostStartsSetup
            ? t(
                'components.agentSessionFork.carryHostSetup',
                'The workspace was created. Its agent was not started, but its host may already be running setup.'
              )
            : unconfirmed
              ? t(
                  'components.agentSessionFork.carryStartupBlocked',
                  'The workspace was created. Its setup and agent cannot start until the host confirms.'
                )
              : t(
                  'components.agentSessionFork.carryStartupPaused',
                  'The workspace was created. Its setup and agent start when you open it here.'
                )}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onDecide('stop')}>
            {t('components.agentSessionFork.carryStop', 'Close')}
          </Button>
          {unconfirmed ? null : (
            <Button
              type="button"
              variant={canRetry ? 'secondary' : 'default'}
              onClick={() => onDecide('continue')}
            >
              {needsReview
                ? t('components.agentSessionFork.carryContinueAnyway', 'Open anyway')
                : t('components.agentSessionFork.carryContinue', 'Open without changes')}
            </Button>
          )}
          {canRetry ? (
            <Button type="button" onClick={() => onDecide('retry')}>
              {unconfirmed
                ? t('components.agentSessionFork.carryCheckAgain', 'Check again')
                : t('components.agentSessionFork.carryRetry', 'Try again')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
