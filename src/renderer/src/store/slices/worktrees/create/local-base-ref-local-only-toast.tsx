import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { operationParams, settleLostSync } from './local-base-ref-local-only-sync-calls'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { LocalBaseRefNotUpdatedCard } from './local-base-ref-not-updated-card'
import { phaseCard, type Phase, type PhaseActions } from './local-base-ref-local-only-phases'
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

// Why: while Git runs, or while a card says a branch was made, a newer create result must not replace it.
const pinnedTargets = new Set<string>()
// Why: a close or auto-close callback of a card's older phase must not retire or unpin its newer phase.
const phaseTokens = new Map<string, number>()
let lastPhaseToken = 0
// Why per operation: a second click must not send a second Undo or a second status check.
const undosInFlight = new Set<string>()
const checksInFlight = new Set<string>()
// Why: a newer card for the same target supersedes an older card's late completions.
const cardGenerations = new Map<string, number>()
let lastCardGeneration = 0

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
  cardGenerations.set(ctx.target, ++lastCardGeneration)
  showPhase(ctx, { kind: 'rest' })
}

/** The card generation an action started on, so its completion lands only on that card. */
function cardGeneration(ctx: LocalOnlyToastContext): number | undefined {
  return cardGenerations.get(ctx.target)
}

function showIfCurrent(
  ctx: LocalOnlyToastContext,
  generation: number | undefined,
  phase: Phase
): void {
  if (cardGenerations.get(ctx.target) === generation) {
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

function showPhase(ctx: LocalOnlyToastContext, phase: Phase): void {
  if (PINNING_PHASES.has(phase.kind)) {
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
  const token = ++lastPhaseToken
  phaseTokens.set(ctx.target, token)
  const onClosed = (): void => {
    if (phaseTokens.get(ctx.target) !== token) {
      return
    }
    phaseTokens.delete(ctx.target)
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
  // Buttons act only while their card shows the current phase.
  const live =
    <Args extends unknown[]>(run: (...args: Args) => void) =>
    (...args: Args): void => {
      if (phaseTokens.get(ctx.target) === token) {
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
          // Remounts only to open the details by default, when a checkout landed as the branch moved.
          key={phase.kind === 'synced' && phase.checkedOutAfter ? 'synced-checked-out' : 'card'}
          defaultOpen={phase.kind === 'synced' && phase.checkedOutAfter}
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
  const generation = cardGeneration(ctx)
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
    .then((result) => showIfCurrent(ctx, generation, syncPhase(operationId, result)))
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
  const generation = cardGeneration(ctx)
  showPhase(ctx, { kind: 'sync_uncertain', operationId, backupBranch, checking: true })
  void settleLostSync(ctx, operationId)
    .then((result) =>
      showIfCurrent(
        ctx,
        generation,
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
  const generation = cardGeneration(ctx)
  showPhase(ctx, { kind: 'undoing', operationId, backupBranch })
  // The host restores only what this operation moved, and only once.
  void callRuntimeRpc<LocalBaseBranchUndoResult>(
    ctx.runtimeTarget,
    'git.undoLocalBaseBranchSync',
    operationParams(ctx, operationId),
    { timeoutMs: 60_000, wake: true }
  )
    .catch((): LocalBaseBranchUndoResult => ({ status: 'uncertain', backupBranch }))
    .then((result) =>
      showIfCurrent(
        ctx,
        generation,
        result.status === 'restored'
          ? { kind: 'restored', backupBranch: result.backupBranch }
          : result.status === 'failed'
            ? { kind: 'undo_failed', operationId, backupBranch, failure: result }
            : { kind: 'undo_uncertain', backupBranch }
      )
    )
    .finally(() => undosInFlight.delete(operationId))
}
