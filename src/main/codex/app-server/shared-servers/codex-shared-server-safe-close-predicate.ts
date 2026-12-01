import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerTurns } from './codex-shared-server-turns'

export type SafeClosePredicateContext = {
  readonly leases: ReadonlySet<CodexSharedServerLease>
  readonly turns: CodexSharedServerTurns
  readonly physicalConnection: CodexAppServerConnection | null
  readonly pendingRetirements: ReadonlyMap<CodexSharedServerLease, () => boolean>
  readonly hungRequestsByLease: ReadonlyMap<CodexSharedServerLease, ReadonlySet<Promise<unknown>>>
  readonly liveItemsByThread: ReadonlyMap<string, ReadonlyMap<string, unknown>>
  readonly hasRunningTurn: (threads: Iterable<string>) => boolean
}

function hasNonHungPendingOpens(
  lease: CodexSharedServerLease,
  hung: ReadonlySet<Promise<unknown>> | undefined
): boolean {
  for (const open of lease.pendingOpens) {
    if (!hung?.has(open)) {
      return true
    }
  }
  return false
}

function hasNonHungOutstanding(
  lease: CodexSharedServerLease,
  hung: ReadonlySet<Promise<unknown>> | undefined
): boolean {
  for (const request of lease.outstanding.keys()) {
    if (!hung?.has(request)) {
      return true
    }
  }
  return false
}

function leaseHasProtectedWork(
  lease: CodexSharedServerLease,
  liveItemsByThread: SafeClosePredicateContext['liveItemsByThread']
): boolean {
  if (lease.recovery.pendingServerRequests.size > 0 || lease.recovery.hasProtectedWorkload) {
    return true
  }
  const threads = [...lease.threads, ...lease.abandonedThreads]
  return threads.some((id) => (liveItemsByThread.get(id)?.size ?? 0) > 0)
}

function canCloseQuarantinedLease(
  ctx: SafeClosePredicateContext,
  lease: CodexSharedServerLease,
  canCloseSelf: () => boolean
): boolean {
  return (
    canCloseSelf() &&
    !leaseHasProtectedWork(lease, ctx.liveItemsByThread) &&
    lease.queue.pending === 0 &&
    !lease.restored &&
    !lease.readsFailed &&
    lease.pendingOpens.size === 0
  )
}

function canCloseHungActorLease(
  ctx: SafeClosePredicateContext,
  lease: CodexSharedServerLease
): boolean {
  const hung = ctx.hungRequestsByLease.get(lease)
  if (
    leaseHasProtectedWork(lease, ctx.liveItemsByThread) ||
    lease.queue.pending > 0 ||
    lease.restored ||
    lease.readsFailed ||
    hasNonHungPendingOpens(lease, hung) ||
    hasNonHungOutstanding(lease, hung) ||
    lease.recovery.unsettledInterrupts.size > 0
  ) {
    return false
  }
  const threads = [...lease.threads, ...lease.abandonedThreads]
  return !(
    ctx.hasRunningTurn(threads) ||
    ctx.turns.anyStartPending(threads, { exclude: hung, ignoreTimedOut: true })
  )
}

function isSiblingSafeToClose(
  ctx: SafeClosePredicateContext,
  other: CodexSharedServerLease,
  ignoreTimedOut: boolean
): boolean {
  if (
    other.restored ||
    other.readsFailed ||
    other.isClosing ||
    other.recovery.hasUnconfirmedTurn ||
    other.pendingOpens.size > 0 ||
    other.outstanding.size > 0 ||
    other.recovery.pendingServerRequests.size > 0 ||
    other.queue.pending > 0 ||
    other.refusedInterrupts.size > 0 ||
    other.recovery.unsettledInterrupts.size > 0 ||
    other.recovery.hasProtectedWorkload
  ) {
    return false
  }
  const threads = [...other.threads, ...other.abandonedThreads]
  return !(
    ctx.hasRunningTurn(threads) ||
    ctx.turns.anyStartPending(threads, { ignoreTimedOut }) ||
    threads.some((id) => (ctx.liveItemsByThread.get(id)?.size ?? 0) > 0)
  )
}

/** Synchronous same-tick safety predicate over every lease before closing a shared server. */
export function canCloseAllSharedServerLeases(
  ctx: SafeClosePredicateContext,
  allowHungActors: boolean
): boolean {
  if (ctx.physicalConnection?.relay?.reattached === true) {
    return false
  }
  for (const lease of ctx.leases) {
    const consent = ctx.pendingRetirements.get(lease)
    if (consent) {
      if (!canCloseQuarantinedLease(ctx, lease, consent)) {
        return false
      }
    } else if (allowHungActors && ctx.hungRequestsByLease.has(lease)) {
      if (!canCloseHungActorLease(ctx, lease)) {
        return false
      }
    } else if (!isSiblingSafeToClose(ctx, lease, allowHungActors)) {
      return false
    }
  }
  return true
}
