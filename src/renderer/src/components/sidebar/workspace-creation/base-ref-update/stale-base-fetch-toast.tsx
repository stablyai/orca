import { showToastCard } from '@/lib/notifications/toast-history'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  dismissLocalBaseRefToast,
  openLocalBaseRefToastId,
  renderLocalBaseRefToast,
  rerenderLocalBaseRefToast,
  retireLocalBaseRefToast
} from './local-base-ref-toast-lifecycle'
import { StaleBaseFetchCard } from './stale-base-fetch-card'
import {
  staleBaseFailedCopy,
  staleBaseNotMovedCopy,
  staleBaseRetryLabels,
  staleBaseUpdatedCopy
} from './stale-base-fetch-copy'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  StaleWorktreeBase,
  StaleWorktreeBaseRetryResult
} from '#shared/worktree/base-refs/stale-worktree-base'

type StaleBaseToastContext = {
  worktreeId: string
  /** Where the create ran; Try again runs its Git there. */
  runtimeTarget: RuntimeClientTarget
}

type Phase =
  | { kind: 'failed' | 'retrying'; staleBase: StaleWorktreeBase }
  | { kind: 'updated' | 'not_moved'; base: string }

// Covers a queued fetch, the fetch's own 60s limit and the checkout after it.
const RETRY_TIMEOUT_MS = 150_000

/** The create's base could not be fetched, so the new workspace may be behind it. */
export function showStaleBaseFetchToast(
  staleBase: StaleWorktreeBase,
  ctx: StaleBaseToastContext
): void {
  showPhase(ctx, { kind: 'failed', staleBase })
}

function phaseCopy(phase: Phase) {
  switch (phase.kind) {
    case 'failed':
    case 'retrying':
      return staleBaseFailedCopy(phase.staleBase)
    case 'updated':
      return staleBaseUpdatedCopy(phase.base)
    case 'not_moved':
      return staleBaseNotMovedCopy(phase.base)
  }
}

function showPhase(ctx: StaleBaseToastContext, phase: Phase): void {
  const host = ctx.runtimeTarget.kind === 'environment' ? ctx.runtimeTarget.environmentId : 'local'
  const target = `stale-base-fetch:${host}:${ctx.worktreeId}`
  // A result the user closed the card on still shows, in a fresh toast.
  const id = openLocalBaseRefToastId(target)
  const onClosed = (): void => retireLocalBaseRefToast(target, id)
  // Fetching a branch the remote no longer has cannot succeed.
  const retryable =
    (phase.kind === 'failed' || phase.kind === 'retrying') &&
    phase.staleBase.cause !== 'missing_branch'
      ? phase
      : undefined
  renderLocalBaseRefToast(target, id, () => {
    showToastCard(
      phase.kind === 'updated' ? phaseCopy(phase) : undefined,
      () => (
        <StaleBaseFetchCard
          tone={phase.kind === 'updated' ? 'success' : 'warning'}
          copy={phaseCopy(phase)}
          retry={
            retryable
              ? {
                  labels: staleBaseRetryLabels(),
                  busy: retryable.kind === 'retrying',
                  onClick: () => retry(ctx, retryable.staleBase)
                }
              : undefined
          }
          closeLabel={translate('auto.store.slices.worktrees.localBaseRefClose', 'Close')}
          onClose={() => dismissLocalBaseRefToast(target, id)}
          onResize={() => rerenderLocalBaseRefToast(target, id)}
        />
      ),
      {
        id,
        className: 'w-[var(--width)]',
        duration: phase.kind === 'updated' ? undefined : Infinity,
        closeButton: false,
        dismissible: true,
        onDismiss: onClosed,
        onAutoClose: onClosed
      }
    )
  })
}

function retry(ctx: StaleBaseToastContext, staleBase: StaleWorktreeBase): void {
  showPhase(ctx, { kind: 'retrying', staleBase })
  void callRuntimeRpc(
    ctx.runtimeTarget,
    'git.retryStaleBase',
    { worktree: toRuntimeWorktreeSelector(ctx.worktreeId), baseRef: staleBase.base },
    { timeoutMs: RETRY_TIMEOUT_MS, wake: true }
  )
    // A lost reply says nothing about Git, so name no cause; trying again is safe.
    .catch((): StaleWorktreeBaseRetryResult => ({
      status: 'fetch_failed',
      staleBase: { ...staleBase, cause: 'other', reason: undefined }
    }))
    .then((result) =>
      showPhase(
        ctx,
        result.status === 'fetch_failed'
          ? { kind: 'failed', staleBase: result.staleBase }
          : { kind: result.status, base: staleBase.base }
      )
    )
}
