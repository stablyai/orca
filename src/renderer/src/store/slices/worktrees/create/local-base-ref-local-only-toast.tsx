import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { operationParams, settleLostSync } from './local-base-ref-local-only-sync-calls'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  failureReason,
  localOnlyReason,
  notUpdatedTitle,
  restoredTitle,
  syncedTitle,
  syncFailedTitle,
  syncUncertainTitle,
  undoFailedTitle
} from './local-base-ref-local-only-copy'
import {
  backupLine,
  branchTitle,
  LocalBaseRefCardDetailText,
  LocalBaseRefNotUpdatedCard,
  TruncatedLine,
  type LocalBaseRefCardAction,
  type LocalBaseRefCardTone
} from './local-base-ref-not-updated-card'
import {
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
  /** The toast lifecycle key: one card per host, repo and branch. */
  target: string
  repoId: string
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
  | { kind: 'synced'; operationId: string; backupBranch: string; checkedOutAfter: boolean }
  | { kind: 'undoing'; operationId: string; backupBranch: string }
  | { kind: 'restored'; backupBranch: string }
  | { kind: 'sync_failed'; failure: LocalBaseBranchSyncFailure }
  | { kind: 'sync_uncertain'; operationId: string; backupBranch?: string; checking: boolean }
  | { kind: 'undo_failed'; backupBranch: string; failure: LocalBaseBranchSyncFailure }
  | { kind: 'undo_uncertain'; backupBranch: string }

// Why: while Git runs, or while a card says a branch was made, a newer create result must not replace it.
const pinnedTargets = new Set<string>()
// Why: a close or auto-close callback of a card's older phase must not retire or unpin its newer phase.
const phaseTokens = new Map<string, number>()
let lastPhaseToken = 0
// Why: Undo is single-use on the host; a second click must not turn a restore into an error card.
const undosInFlight = new Set<string>()

// Why: sonner's public options omit this, but an in-place variant switch must clear it.
const CLEAR_INFO_TOAST_FIELDS: Record<string, undefined> = { type: undefined }

/** True while this target's card runs Sync or Undo, or reports a new branch the user has not closed. */
export function isLocalOnlyCardPinned(target: string): boolean {
  return pinnedTargets.has(target)
}

export function shortRemoteBranch(result: LocalBaseRefRefreshResult): string {
  return result.baseRef.replace(/^refs\/remotes\//, '')
}

/** The Sync card for local-only commits on a branch no worktree has checked out. */
export function showLocalOnlyCommitsToast(ctx: LocalOnlyToastContext): void {
  showPhase(ctx, { kind: 'rest' })
}

const PINNING_PHASES: ReadonlySet<Phase['kind']> = new Set([
  'syncing',
  'undoing',
  'synced',
  'sync_uncertain',
  'undo_uncertain'
])

function showPhase(ctx: LocalOnlyToastContext, phase: Phase): void {
  if (PINNING_PHASES.has(phase.kind)) {
    pinnedTargets.add(ctx.target)
  } else {
    pinnedTargets.delete(ctx.target)
  }
  // The open card's id, or a fresh one when the user closed it while Git ran: an outcome is always shown.
  const id = openLocalBaseRefToastId(ctx.target)
  const busy = phase.kind === 'syncing' || phase.kind === 'undoing'
  const token = ++lastPhaseToken
  phaseTokens.set(ctx.target, token)
  const onClosed = (): void => {
    if (phaseTokens.get(ctx.target) !== token) {
      return
    }
    retireLocalBaseRefToast(ctx.target, id)
    // A running write keeps its pin so its outcome still shows; a closed outcome releases it.
    if (!busy) {
      pinnedTargets.delete(ctx.target)
    }
  }
  const close = (): void => {
    onClosed()
    toast.dismiss(id)
  }
  const onResize = (): void => rerenderLocalBaseRefToast(ctx.target, id)
  const render = (): void => {
    toast.custom(
      () => (
        <LocalBaseRefNotUpdatedCard
          // Remounts only to open the details by default, when a checkout landed as the branch moved.
          key={phase.kind === 'synced' && phase.checkedOutAfter ? 'synced-checked-out' : 'card'}
          defaultOpen={phase.kind === 'synced' && phase.checkedOutAfter}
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
        // A restore only confirms what the user asked for, so it leaves on its own.
        duration: phase.kind === 'restored' ? undefined : Infinity,
        closeButton: false,
        dismissible: true,
        onDismiss: onClosed,
        onAutoClose: onClosed,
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
      const matches = translate(
        'auto.store.slices.worktrees.localBaseRefSyncedDetail',
        '{{value0}} now matches {{value1}}.',
        { value0: branch, value1: ctx.remoteBranch }
      )
      const checkedOut =
        phase.kind === 'synced' && phase.checkedOutAfter
          ? translate(
              'auto.store.slices.worktrees.localBaseRefSyncedCheckedOutAfter',
              '{{value0}} was checked out as it synced. That checkout’s files were not changed.',
              { value0: branch }
            )
          : undefined
      return {
        tone: 'success',
        ...branchTitle(syncedTitle, branch),
        reason: backupLine(movedFormat, branch, phase.backupBranch),
        reasonText: movedFormat(phase.backupBranch),
        action: {
          label:
            phase.kind === 'undoing'
              ? translate('auto.store.slices.worktrees.localBaseRefUndoing', 'Undoing…')
              : translate('auto.store.slices.worktrees.localBaseRefUndo', 'Undo'),
          pending: phase.kind === 'undoing',
          onClick: () => runUndo(ctx, phase.operationId, phase.backupBranch)
        },
        details: (
          <>
            <p className="mt-1 text-popover-foreground/80">{matches}</p>
            {checkedOut ? <p className="text-popover-foreground/80">{checkedOut}</p> : null}
          </>
        )
      }
    }
    case 'restored': {
      const stayFormat = (slot: string): string =>
        translate(
          'auto.store.slices.worktrees.localBaseRefRestoredKept',
          'Your commits stay on {{value0}}',
          { value0: slot }
        )
      return {
        tone: 'success',
        ...branchTitle(restoredTitle, branch),
        reason: backupLine(stayFormat, branch, phase.backupBranch),
        reasonText: stayFormat(phase.backupBranch)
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
      const reasonText = phase.backupBranch
        ? translate(
            'auto.store.slices.worktrees.localBaseRefSyncUncertainNamed',
            'If it went through, your commits are on {{value0}}.',
            { value0: phase.backupBranch }
          )
        : translate(
            'auto.store.slices.worktrees.localBaseRefSyncUncertain',
            'If it went through, your commits are on a new branch starting with {{value0}}-backup.',
            { value0: branch }
          )
      return {
        tone: 'error',
        ...branchTitle(syncUncertainTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
        action: {
          label: phase.checking
            ? translate('auto.store.slices.worktrees.localBaseRefChecking', 'Checking…')
            : translate('auto.store.slices.worktrees.localBaseRefCheckAgain', 'Check again'),
          pending: phase.checking,
          onClick: () => runCheckAgain(ctx, phase.operationId, phase.backupBranch)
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
          : translate(
              'auto.store.slices.worktrees.localBaseRefUndoUncertain',
              'Orca couldn’t confirm whether {{value0}} was restored.',
              { value0: branch }
            )
      const kept = translate(
        'auto.store.slices.worktrees.localBaseRefUndoFailedKept',
        'Your commits are still on {{value0}}.',
        { value0: phase.backupBranch }
      )
      const gitOutput = phase.kind === 'undo_failed' ? phase.failure.gitOutput : undefined
      return {
        tone: 'error',
        ...branchTitle(undoFailedTitle, branch),
        reason: <TruncatedLine text={reasonText} />,
        reasonText,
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

function syncPhase(operationId: string, result: LocalBaseBranchSyncResult): Phase {
  switch (result.status) {
    case 'synced':
      return {
        kind: 'synced',
        operationId,
        backupBranch: result.backupBranch,
        checkedOutAfter: result.checkedOutAfter === true
      }
    case 'failed':
      return { kind: 'sync_failed', failure: result }
    case 'uncertain':
      return {
        kind: 'sync_uncertain',
        operationId,
        backupBranch: result.backupBranch,
        checking: false
      }
  }
}

function runSync(ctx: LocalOnlyToastContext): void {
  // One write per card at a time, even from a re-shown card.
  if (pinnedTargets.has(ctx.target)) {
    return
  }
  // Names this one write on the host: its status and Undo can only ever follow it.
  const operationId = createNonSecureContextUuid()
  showPhase(ctx, { kind: 'syncing' })
  void callRuntimeRpc<LocalBaseBranchSyncResult>(
    ctx.runtimeTarget,
    'git.syncLocalBaseBranch',
    {
      ...operationParams(ctx, operationId),
      localBranch: ctx.localBranch,
      localOid: ctx.localOnly.localOid,
      remoteOid: ctx.localOnly.remoteOid
    },
    { timeoutMs: 60_000, wake: true }
  )
    // A lost reply is not a failure: the host may have written, so ask it before saying anything.
    .catch(() => settleLostSync(ctx, operationId))
    .then((result) => showPhase(ctx, syncPhase(operationId, result)))
}

function runCheckAgain(
  ctx: LocalOnlyToastContext,
  operationId: string,
  backupBranch: string | undefined
): void {
  showPhase(ctx, { kind: 'sync_uncertain', operationId, backupBranch, checking: true })
  void settleLostSync(ctx, operationId).then((result) =>
    showPhase(
      ctx,
      result.status === 'uncertain' && !result.backupBranch
        ? { kind: 'sync_uncertain', operationId, backupBranch, checking: false }
        : syncPhase(operationId, result)
    )
  )
}

function runUndo(ctx: LocalOnlyToastContext, operationId: string, backupBranch: string): void {
  if (undosInFlight.has(operationId)) {
    return
  }
  undosInFlight.add(operationId)
  showPhase(ctx, { kind: 'undoing', operationId, backupBranch })
  // The host restores only what this operation moved, and only once.
  void callRuntimeRpc<LocalBaseBranchUndoResult>(
    ctx.runtimeTarget,
    'git.undoLocalBaseBranchSync',
    operationParams(ctx, operationId),
    { timeoutMs: 60_000, wake: true }
  )
    .catch((): LocalBaseBranchUndoResult => ({ status: 'uncertain', backupBranch }))
    .then((result) => {
      undosInFlight.delete(operationId)
      if (result.status === 'restored') {
        showPhase(ctx, { kind: 'restored', backupBranch: result.backupBranch })
      } else if (result.status === 'failed') {
        showPhase(ctx, { kind: 'undo_failed', backupBranch, failure: result })
      } else {
        showPhase(ctx, { kind: 'undo_uncertain', backupBranch })
      }
    })
}
