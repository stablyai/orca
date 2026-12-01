import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { operationParams, settleLostSync } from './local-base-ref-local-only-sync-calls'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { LocalBaseRefNotUpdatedCard } from './local-base-ref-not-updated-card'
import {
  hasCheckedOutWarning,
  phaseCard,
  type Phase,
  type PhaseActions
} from './local-base-ref-local-only-phases'
import {
  hasOpenLocalBaseRefToast,
  isLocalBaseRefToastShowing,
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

// Why: while Git runs, or while a card says a branch was made or warns about a checkout, a newer create result must not replace it.
const pinnedTargets = new Set<string>()
// Why per operation: a second click must not send a second Undo or a second status check.
const undosInFlight = new Set<string>()
const checksInFlight = new Set<string>()

// Why: sonner's public options omit this, but an in-place variant switch must clear it.
const CLEAR_INFO_TOAST_FIELDS: Record<string, undefined> = { type: undefined }

/** True while this target's card runs Sync or Undo, or reports a new branch or a checkout warning the user has not closed. */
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

/** One shown phase of a card. Any newer result for the target, of any variant, replaces its render. */
type ShownPhase = { id: string; render: () => void }

function isShowing(ctx: LocalOnlyToastContext, shown: ShownPhase): boolean {
  return isLocalBaseRefToastShowing(ctx.target, shown.id, shown.render)
}

/** An action's outcome lands on the busy card it started from, or reopens one the user closed mid-run. */
function showOutcome(ctx: LocalOnlyToastContext, started: ShownPhase, phase: Phase): void {
  if (isShowing(ctx, started) || !hasOpenLocalBaseRefToast(ctx.target)) {
    showPhase(ctx, phase)
  }
}

const PINNING_PHASES: ReadonlySet<Phase['kind']> = new Set([
  'syncing',
  'undoing',
  'synced',
  'sync_uncertain',
  'undo_failed',
  'undo_uncertain'
])

function showPhase(ctx: LocalOnlyToastContext, phase: Phase): ShownPhase {
  const warned = hasCheckedOutWarning(phase)
  if (PINNING_PHASES.has(phase.kind) || warned) {
    pinnedTargets.add(ctx.target)
  } else {
    pinnedTargets.delete(ctx.target)
  }
  // The open card's id, or a fresh one when the user closed it while Git ran: an outcome is always shown.
  const id = openLocalBaseRefToastId(ctx.target)
  // A running write or status check keeps its pin across a close, so its outcome still shows.
  const busy =
    phase.kind === 'syncing' ||
    phase.kind === 'undoing' ||
    (phase.kind === 'sync_uncertain' && phase.checking)
  // Every callback below acts only while this exact phase is the one showing: a newer phase or any
  // other result for the target replaces the render, and a close retires it.
  const current = (): boolean => isLocalBaseRefToastShowing(ctx.target, id, render)
  const onClosed = (): void => {
    if (!current()) {
      return
    }
    retireLocalBaseRefToast(ctx.target, id)
    // A running write keeps its pin so its outcome still shows; a closed outcome releases it.
    if (!busy) {
      pinnedTargets.delete(ctx.target)
    }
  }
  const close = (): void => {
    if (!current()) {
      return
    }
    onClosed()
    toast.dismiss(id)
  }
  const onResize = (): void => rerenderLocalBaseRefToast(ctx.target, id)
  const live =
    <Args extends unknown[]>(run: (...args: Args) => void) =>
    (...args: Args): void => {
      if (current()) {
        run(...args)
      }
    }
  const actions: PhaseActions = {
    sync: live(() => runSync(ctx)),
    undo: live((operationId: string, backupBranch: string) =>
      runUndo(ctx, operationId, backupBranch)
    ),
    checkAgain: live((operationId: string, backupBranch: string | undefined) =>
      runCheckAgain(ctx, operationId, backupBranch)
    ),
    stopChecking: live(() => ctx.stopChecking(close))
  }
  const render = (): void => {
    toast.custom(
      () => (
        <LocalBaseRefNotUpdatedCard
          // Remounts only to open the details by default, when a checkout may own the branch after the write.
          key={warned ? `${phase.kind}-checked-out` : 'card'}
          defaultOpen={warned}
          {...phaseCard(ctx, phase, actions)}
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
        // A clean restore only confirms what the user asked for, so it leaves on its own.
        duration: phase.kind === 'restored' && !warned ? undefined : Infinity,
        closeButton: false,
        dismissible: true,
        onDismiss: onClosed,
        onAutoClose: onClosed,
        ...CLEAR_INFO_TOAST_FIELDS
      }
    )
  }
  renderLocalBaseRefToast(ctx.target, id, render)
  return { id, render }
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
  const started = showPhase(ctx, { kind: 'syncing' })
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
    .then((result) => showOutcome(ctx, started, syncPhase(operationId, result)))
}

function runCheckAgain(
  ctx: LocalOnlyToastContext,
  operationId: string,
  backupBranch: string | undefined
): void {
  if (checksInFlight.has(operationId)) {
    return
  }
  checksInFlight.add(operationId)
  const started = showPhase(ctx, {
    kind: 'sync_uncertain',
    operationId,
    backupBranch,
    checking: true
  })
  void settleLostSync(ctx, operationId)
    .then((result) =>
      showOutcome(
        ctx,
        started,
        result.status === 'uncertain' && !result.backupBranch
          ? { kind: 'sync_uncertain', operationId, backupBranch, checking: false }
          : syncPhase(operationId, result)
      )
    )
    .finally(() => checksInFlight.delete(operationId))
}

function runUndo(ctx: LocalOnlyToastContext, operationId: string, backupBranch: string): void {
  if (undosInFlight.has(operationId)) {
    return
  }
  undosInFlight.add(operationId)
  const started = showPhase(ctx, { kind: 'undoing', operationId, backupBranch })
  // The host restores only what this operation moved, and only once.
  void callRuntimeRpc<LocalBaseBranchUndoResult>(
    ctx.runtimeTarget,
    'git.undoLocalBaseBranchSync',
    operationParams(ctx, operationId),
    { timeoutMs: 60_000, wake: true }
  )
    .catch((): LocalBaseBranchUndoResult => ({ status: 'uncertain', backupBranch }))
    .then((result) =>
      showOutcome(
        ctx,
        started,
        result.status === 'restored'
          ? {
              kind: 'restored',
              backupBranch: result.backupBranch,
              // An older host omits the flag: plain success.
              checkedOutAfter: result.checkedOutAfter === true
            }
          : result.status === 'failed'
            ? { kind: 'undo_failed', operationId, backupBranch, failure: result }
            : { kind: 'undo_uncertain', operationId, backupBranch }
      )
    )
    .finally(() => undosInFlight.delete(operationId))
}
