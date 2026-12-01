import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  LocalBaseRefCardDetailText,
  LocalBaseRefNotUpdatedCard,
  TextAroundName,
  TruncatedLine,
  type LocalBaseRefCardAction,
  type LocalBaseRefCardTone
} from './local-base-ref-not-updated-card'
import {
  dismissLocalBaseRefToast,
  openLocalBaseRefToastId,
  renderLocalBaseRefToast,
  rerenderLocalBaseRefToast,
  retireLocalBaseRefToast
} from './local-base-ref-toast-lifecycle'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  LocalBaseBranchLocalOnlyCommits,
  LocalBaseRefRefreshResult
} from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import type {
  LocalBaseBranchSyncFailure,
  LocalBaseBranchSyncResult,
  LocalBaseBranchUndoResult
} from '../../../../../../shared/worktree/base-refs/local-base-branch-sync'

export type LocalOnlyToastContext = {
  /** The toast lifecycle key: one card per repo and branch. */
  target: string
  localBranch: string
  /** `origin/main`, what Sync makes the branch match. */
  remoteBranch: string
  localOnly: LocalBaseBranchLocalOnlyCommits
  runtimeTarget: RuntimeClientTarget
  worktreeId: string
  stopChecking: (closeToast: () => void) => void
}

type Phase =
  | { kind: 'rest' }
  | { kind: 'syncing' }
  | { kind: 'synced'; backupBranch: string }
  | { kind: 'undoing'; backupBranch: string }
  | { kind: 'sync_failed'; failure: LocalBaseBranchSyncFailure }
  | { kind: 'undo_failed'; backupBranch: string; failure: LocalBaseBranchSyncFailure }

// Why per target: a re-shown card must not start a second write while the first is still running.
const writesInFlight = new Set<string>()

// Why: sonner's public options omit this, but an in-place variant switch must clear it.
const CLEAR_INFO_TOAST_FIELDS: Record<string, undefined> = { type: undefined }

export function shortRemoteBranch(result: LocalBaseRefRefreshResult): string {
  return result.baseRef.replace(/^refs\/remotes\//, '')
}

/** The Sync card for local-only commits on a branch no worktree has checked out. */
export function showLocalOnlyCommitsToast(ctx: LocalOnlyToastContext): void {
  showPhase(ctx, { kind: 'rest' })
}

function showPhase(ctx: LocalOnlyToastContext, phase: Phase): void {
  // The open card's id, or a fresh one when the user closed it while Git ran: an outcome is always shown.
  const id = openLocalBaseRefToastId(ctx.target)
  const close = (): void => dismissLocalBaseRefToast(ctx.target, id)
  const onResize = (): void => rerenderLocalBaseRefToast(ctx.target, id)
  const render = (): void => {
    toast.custom(
      () => (
        <LocalBaseRefNotUpdatedCard
          // A new phase starts with its details closed.
          key={phase.kind}
          {...phaseCard(ctx, phase, close)}
          closeLabel={translate('auto.store.slices.worktrees.localBaseRefClose', 'Close')}
          onClose={close}
          onResize={onResize}
        />
      ),
      {
        id,
        className: 'w-[var(--width)]',
        description: undefined,
        // Why Infinity for success too: the card says a new branch was made, which nobody should miss.
        duration: Infinity,
        closeButton: false,
        dismissible: true,
        onDismiss: () => retireLocalBaseRefToast(ctx.target, id),
        ...CLEAR_INFO_TOAST_FIELDS
      }
    )
  }
  renderLocalBaseRefToast(ctx.target, id, render)
}

type PhaseCard = {
  tone: LocalBaseRefCardTone
  title: React.ReactNode
  titleText: string
  reason: React.ReactNode
  reasonText: string
  action?: LocalBaseRefCardAction
  details?: React.ReactNode
}

function phaseCard(ctx: LocalOnlyToastContext, phase: Phase, close: () => void): PhaseCard {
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
          label:
            phase.kind === 'syncing'
              ? translate('auto.store.slices.worktrees.localBaseRefSyncing', 'Syncing…')
              : translate('auto.store.slices.worktrees.localBaseRefSync', 'Sync'),
          tooltip: translate(
            'auto.store.slices.worktrees.localBaseRefSyncTooltip',
            'Move {{count}} commits to a new branch, then match {{value0}}',
            {
              count,
              value0: ctx.remoteBranch,
              defaultValue_one: 'Move {{count}} commit to a new branch, then match {{value0}}'
            }
          ),
          pending: phase.kind === 'syncing',
          onClick: () => runSync(ctx)
        },
        details: (
          <button
            type="button"
            className="mt-1 rounded-sm text-left text-popover-foreground/80 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => ctx.stopChecking(close)}
          >
            {translate(
              'auto.store.slices.worktrees.localBaseRefStopChecking',
              'Stop checking {{value0}}',
              { value0: branch }
            )}
          </button>
        )
      }
    }
    case 'synced':
    case 'undoing': {
      const movedFormat = (slot: string): string =>
        translate(
          'auto.store.slices.worktrees.localBaseRefSyncedMoved',
          'Your {{count}} commits moved to new branch {{value0}}',
          {
            count,
            value0: slot,
            defaultValue_one: 'Your {{count}} commit moved to new branch {{value0}}'
          }
        )
      return {
        tone: 'success',
        ...branchTitle(syncedTitle, branch),
        reason: (
          <TextAroundName
            format={movedFormat}
            name={phase.backupBranch}
            code
            // Keeps `backup-2` after the "…": it tells the new branch apart from the synced one.
            tailLength={Math.max(
              1,
              Array.from(phase.backupBranch).length - Array.from(branch).length - 1
            )}
          />
        ),
        reasonText: movedFormat(phase.backupBranch),
        action: {
          label:
            phase.kind === 'undoing'
              ? translate('auto.store.slices.worktrees.localBaseRefUndoing', 'Undoing…')
              : translate('auto.store.slices.worktrees.localBaseRefUndo', 'Undo'),
          pending: phase.kind === 'undoing',
          onClick: () => runUndo(ctx, phase.backupBranch)
        },
        details: (
          <p className="mt-1 text-popover-foreground/80">
            {translate(
              'auto.store.slices.worktrees.localBaseRefSyncedDetail',
              '{{value0}} now matches {{value1}}.',
              { value0: branch, value1: ctx.remoteBranch }
            )}
          </p>
        )
      }
    }
    case 'sync_failed': {
      const reasonText = syncFailureReason(phase.failure, branch)
      return {
        tone: 'error',
        ...branchTitle(syncFailedTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
        ...(phase.failure.message
          ? { details: <LocalBaseRefCardDetailText text={phase.failure.message} /> }
          : {})
      }
    }
    case 'undo_failed': {
      const reasonText = undoFailureReason(phase.failure, branch)
      const kept = translate(
        'auto.store.slices.worktrees.localBaseRefUndoFailedKept',
        'Your commits are still on {{value0}}.',
        { value0: phase.backupBranch }
      )
      return {
        tone: 'error',
        ...branchTitle(undoFailedTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
        details: (
          <>
            <p className="mt-1 text-popover-foreground/80 [overflow-wrap:anywhere]">{kept}</p>
            {phase.failure.message ? (
              <LocalBaseRefCardDetailText text={phase.failure.message} />
            ) : null}
          </>
        )
      }
    }
  }
}

function branchTitle(
  format: (slot: string) => string,
  branch: string
): Pick<PhaseCard, 'title' | 'titleText'> {
  return { title: <TextAroundName format={format} name={branch} />, titleText: format(branch) }
}

export function notUpdatedTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefNotUpdated', '{{value0}} not updated', {
    value0: branch
  })
}

function syncedTitle(branch: string): string {
  return translate('auto.store.slices.worktrees.localBaseRefSynced', '{{value0}} synced', {
    value0: branch
  })
}

function syncFailedTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefSyncFailed',
    "Couldn't sync {{value0}}",
    {
      value0: branch
    }
  )
}

function undoFailedTitle(branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefUndoFailed',
    "Couldn't undo the {{value0}} sync",
    { value0: branch }
  )
}

export function localOnlyReason(count: number, branch: string): string {
  return translate(
    'auto.store.slices.worktrees.localBaseRefLocalOnlyCommits',
    '{{count}} commits only on local {{value0}}.',
    { count, value0: branch, defaultValue_one: '{{count}} commit only on local {{value0}}.' }
  )
}

function syncFailureReason(failure: LocalBaseBranchSyncFailure, branch: string): string {
  switch (failure.reason) {
    case 'changed':
      return translate(
        'auto.store.slices.worktrees.localBaseRefSyncChanged',
        'Local {{value0}} changed since this check.',
        { value0: branch }
      )
    case 'checked_out':
      return translate(
        'auto.store.slices.worktrees.localBaseRefSyncCheckedOut',
        '{{value0}} is checked out now.',
        { value0: branch }
      )
    case 'error':
      return translate('auto.store.slices.worktrees.localBaseRefNotUpdatedError', 'Git error.')
  }
}

function undoFailureReason(failure: LocalBaseBranchSyncFailure, branch: string): string {
  return failure.reason === 'changed'
    ? translate(
        'auto.store.slices.worktrees.localBaseRefUndoChanged',
        '{{value0}} moved since the sync.',
        { value0: branch }
      )
    : syncFailureReason(failure, branch)
}

function transportFailure(error: unknown): LocalBaseBranchSyncFailure {
  return {
    ok: false,
    reason: 'error',
    message: error instanceof Error ? error.message : String(error)
  }
}

function runSync(ctx: LocalOnlyToastContext): void {
  if (writesInFlight.has(ctx.target)) {
    return
  }
  writesInFlight.add(ctx.target)
  showPhase(ctx, { kind: 'syncing' })
  void callRuntimeRpc<LocalBaseBranchSyncResult>(
    ctx.runtimeTarget,
    'git.syncLocalBaseBranch',
    {
      worktree: toRuntimeWorktreeSelector(ctx.worktreeId),
      localBranch: ctx.localBranch,
      localOid: ctx.localOnly.localOid,
      remoteOid: ctx.localOnly.remoteOid
    },
    { timeoutMs: 60_000 }
  )
    .catch(transportFailure)
    .then((result) => {
      writesInFlight.delete(ctx.target)
      showPhase(
        ctx,
        result.ok
          ? { kind: 'synced', backupBranch: result.backupBranch }
          : { kind: 'sync_failed', failure: result }
      )
    })
}

function runUndo(ctx: LocalOnlyToastContext, backupBranch: string): void {
  if (writesInFlight.has(ctx.target)) {
    return
  }
  writesInFlight.add(ctx.target)
  showPhase(ctx, { kind: 'undoing', backupBranch })
  void callRuntimeRpc<LocalBaseBranchUndoResult>(
    ctx.runtimeTarget,
    'git.undoLocalBaseBranchSync',
    {
      worktree: toRuntimeWorktreeSelector(ctx.worktreeId),
      localBranch: ctx.localBranch,
      localOid: ctx.localOnly.localOid,
      remoteOid: ctx.localOnly.remoteOid,
      backupBranch
    },
    { timeoutMs: 60_000 }
  )
    .catch(transportFailure)
    .then((result) => {
      writesInFlight.delete(ctx.target)
      if (!result.ok) {
        showPhase(ctx, { kind: 'undo_failed', backupBranch, failure: result })
        return
      }
      const id = openLocalBaseRefToastId(ctx.target)
      dismissLocalBaseRefToast(ctx.target, id)
      if (result.backupKept) {
        toast.info(
          translate(
            'auto.store.slices.worktrees.localBaseRefUndoBackupKept',
            '{{value0}} restored. {{value1}} was kept because it changed.',
            { value0: ctx.localBranch, value1: backupBranch }
          )
        )
      }
    })
}
