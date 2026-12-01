import {
  checkAgainLabel,
  checkedOutAfterFormat,
  failureReason,
  localOnlyReason,
  matchesRemoteLine,
  mayBeOnBackupFormat,
  movedToBackupFormat,
  stayOnBackupFormat,
  stillOnBackupLine,
  stopCheckingLabel,
  syncActionLabel,
  syncTooltip,
  syncUncertainReason,
  undoActionLabel,
  stillHasCommitsFormat,
  undoUncertainTitle,
  notUpdatedTitle,
  restoredTitle,
  syncedTitle,
  syncFailedTitle,
  syncUncertainTitle,
  undoFailedTitle
} from './local-base-ref-local-only-copy'
import {
  backupLine,
  backupTailLength,
  branchTitle,
  NameLedLine,
  LocalBaseRefCardDetailText,
  TextAroundName,
  TruncatedLine,
  type LocalBaseRefCardAction,
  type LocalBaseRefCardTone
} from './local-base-ref-not-updated-card'
import type { LocalBaseBranchSyncFailure } from '../../../../../../shared/worktree/base-refs/local-base-branch-sync'
import type { LocalOnlyToastContext } from './local-base-ref-local-only-toast'

export type Phase =
  | { kind: 'rest' }
  | { kind: 'syncing' }
  | { kind: 'synced'; operationId: string; backupBranch: string; checkedOutAfter: boolean }
  | { kind: 'undoing'; operationId: string; backupBranch: string }
  | { kind: 'restored'; backupBranch: string; checkedOutAfter: boolean }
  | { kind: 'sync_failed'; failure: LocalBaseBranchSyncFailure }
  | { kind: 'sync_uncertain'; operationId: string; backupBranch?: string; checking: boolean }
  | {
      kind: 'undo_failed'
      operationId: string
      backupBranch: string
      failure: LocalBaseBranchSyncFailure
    }
  | { kind: 'undo_uncertain'; operationId: string; backupBranch: string }

/** What a card's buttons do; the toast module guards each against stale cards. */
export type PhaseActions = {
  sync: () => void
  undo: (operationId: string, backupBranch: string) => void
  checkAgain: (operationId: string, backupBranch: string | undefined) => void
  stopChecking: () => void
}

// A proven refusal left Undo usable on the host, so the card offers it again.
export const UNDO_RETRY_REASONS: ReadonlySet<LocalBaseBranchSyncFailure['reason']> = new Set([
  'checked_out',
  'unverifiable',
  'error',
  'busy'
])

/** A write the post-write probe could not call clean: its card pins, stays up and opens its details. */
export function hasCheckedOutWarning(phase: Phase): boolean {
  return (phase.kind === 'synced' || phase.kind === 'restored') && phase.checkedOutAfter
}

/** One line at every width: only the branch name shortens, in the middle. */
function CheckedOutAfterLine({
  branch,
  className = ''
}: {
  branch: string
  className?: string
}): React.JSX.Element {
  return (
    <p
      className={`flex min-w-0 items-baseline overflow-hidden text-popover-foreground/80 ${className}`}
      title={checkedOutAfterFormat(branch)}
    >
      <TextAroundName format={checkedOutAfterFormat} name={branch} />
    </p>
  )
}

export type PhaseCard = {
  tone: LocalBaseRefCardTone
  title: React.ReactNode
  titleText: string
  reason: React.ReactNode
  reasonText: string
  action?: LocalBaseRefCardAction
  details?: React.ReactNode
}

export function phaseCard(
  ctx: LocalOnlyToastContext,
  phase: Phase,
  actions: PhaseActions
): PhaseCard {
  const branch = ctx.localBranch
  const count = ctx.localOnly.commits
  switch (phase.kind) {
    case 'rest':
    case 'syncing': {
      const reasonText = localOnlyReason(count, branch)
      return {
        tone: 'warning',
        ...branchTitle(notUpdatedTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
        action: {
          label: syncActionLabel(phase.kind === 'syncing'),
          tooltip: syncTooltip(count, ctx.remoteBranch),
          pending: phase.kind === 'syncing',
          onClick: actions.sync
        },
        details: (
          <button
            type="button"
            className="mt-1 rounded-sm text-left text-popover-foreground/80 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={actions.stopChecking}
          >
            {stopCheckingLabel(branch)}
          </button>
        )
      }
    }
    case 'synced':
    case 'undoing': {
      const movedFormat = movedToBackupFormat(count)
      return {
        tone: 'success',
        ...branchTitle(syncedTitle, branch),
        reason: (
          <NameLedLine
            format={movedFormat}
            name={phase.backupBranch}
            tailLength={backupTailLength(branch, phase.backupBranch)}
          />
        ),
        reasonText: movedFormat(phase.backupBranch),
        action: {
          label: undoActionLabel(phase.kind === 'undoing'),
          pending: phase.kind === 'undoing',
          onClick: () => actions.undo(phase.operationId, phase.backupBranch)
        },
        details: (
          <>
            <p className="mt-1 text-popover-foreground/80">
              {matchesRemoteLine(branch, ctx.remoteBranch)}
            </p>
            {hasCheckedOutWarning(phase) ? <CheckedOutAfterLine branch={branch} /> : null}
          </>
        )
      }
    }
    case 'restored': {
      return {
        tone: 'success',
        ...branchTitle(restoredTitle, branch),
        reason: backupLine(stayOnBackupFormat, branch, phase.backupBranch),
        reasonText: stayOnBackupFormat(phase.backupBranch),
        ...(phase.checkedOutAfter
          ? { details: <CheckedOutAfterLine branch={branch} className="mt-1" /> }
          : {})
      }
    }
    case 'sync_failed': {
      const reasonText = failureReason(phase.failure, branch, 'sync')
      return {
        tone: 'error',
        ...branchTitle(syncFailedTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
        ...(phase.failure.gitOutput
          ? { details: <LocalBaseRefCardDetailText text={phase.failure.gitOutput} /> }
          : {})
      }
    }
    case 'sync_uncertain': {
      const reasonText = syncUncertainReason(branch, phase.backupBranch)
      return {
        tone: 'error',
        ...branchTitle(syncUncertainTitle, branch),
        reason: phase.backupBranch ? (
          <NameLedLine
            format={mayBeOnBackupFormat}
            name={phase.backupBranch}
            tailLength={backupTailLength(branch, phase.backupBranch)}
          />
        ) : (
          <TruncatedLine text={reasonText} />
        ),
        reasonText,
        action: {
          label: checkAgainLabel(phase.checking),
          pending: phase.checking,
          onClick: () => actions.checkAgain(phase.operationId, phase.backupBranch)
        },
        details: (
          <p className="mt-1 text-popover-foreground/80 [overflow-wrap:anywhere]">{reasonText}</p>
        )
      }
    }
    case 'undo_failed':
    case 'undo_uncertain': {
      const reasonText =
        phase.kind === 'undo_failed'
          ? failureReason(phase.failure, branch, 'undo')
          : stillHasCommitsFormat(phase.backupBranch)
      const kept = stillOnBackupLine(phase.backupBranch)
      const gitOutput = phase.kind === 'undo_failed' ? phase.failure.gitOutput : undefined
      // An unconfirmed Undo may never have reached the host; trying again is safe, since the host
      // runs Undo at most once and only while the branch is still where Sync left it.
      const retry =
        phase.kind === 'undo_uncertain' ||
        (phase.kind === 'undo_failed' && UNDO_RETRY_REASONS.has(phase.failure.reason))
          ? phase
          : undefined
      return {
        tone: 'error',
        ...branchTitle(phase.kind === 'undo_failed' ? undoFailedTitle : undoUncertainTitle, branch),
        reason:
          phase.kind === 'undo_uncertain' ? (
            <NameLedLine
              format={stillHasCommitsFormat}
              name={phase.backupBranch}
              tailLength={backupTailLength(branch, phase.backupBranch)}
            />
          ) : (
            <TruncatedLine text={reasonText} />
          ),
        reasonText,
        ...(retry
          ? {
              action: {
                label: undoActionLabel(false),
                onClick: () => actions.undo(retry.operationId, retry.backupBranch)
              }
            }
          : {}),
        details: (
          <>
            <p className="mt-1 text-popover-foreground/80 [overflow-wrap:anywhere]">{kept}</p>
            {gitOutput ? <LocalBaseRefCardDetailText text={gitOutput} /> : null}
          </>
        )
      }
    }
  }
}
