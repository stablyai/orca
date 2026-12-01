import { readCodexTurnId } from '../codex-structured-thread-facts'
import { classifyCodexSilentTurnNotification } from '../../structured/turns/codex-silent-turn-activity'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { codexFrameThreadId, codexTurnId } from './codex-shared-server-frames'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerTurns } from './codex-shared-server-turns'

type RetirementServer = {
  readonly leases: ReadonlySet<CodexSharedServerLease>
  readonly turns: CodexSharedServerTurns
  readonly exited: boolean
  readonly physicalConnection: CodexAppServerConnection | null
  draining: boolean
  hasRunningTurn: (threads: Iterable<string>) => boolean
  requestRetirementClose: () => Promise<boolean>
  onRecoveryCleared?: () => void
}

export { CodexSharedLeaseRecovery } from './codex-shared-lease-host'

/** Tracks live sibling work and evaluates the synchronous same-tick safe-close predicate. */
export class CodexSharedServerRetirement {
  private closing = false
  private retiring = false
  private activeRequestLease: CodexSharedServerLease | undefined
  /** threadId -> (itemKey -> turnId | null), cleared on item/turn/thread/lease settlement. */
  private readonly liveItemsByThread = new Map<string, Map<string, string | null>>()
  private readonly unsettledInterruptOwners = new Map<string, Set<CodexSharedServerLease>>()
  private readonly pendingRequestOwners = new Map<string, CodexSharedServerLease>()
  private readonly pendingRetirements = new Map<CodexSharedServerLease, () => boolean>()
  private readonly hungRequestsByLease = new Map<CodexSharedServerLease, Set<Promise<unknown>>>()
  private pendingHang: { lease: CodexSharedServerLease | undefined } | null = null

  constructor(private readonly server: RetirementServer) {}

  get isRetiring(): boolean {
    return this.retiring
  }

  get isRecoveryGeneration(): boolean {
    return this.pendingRetirements.size > 0 || this.pendingHang !== null || this.retiring
  }

  markRetiring(): void {
    this.retiring = true
  }

  currentRequestLease = (): CodexSharedServerLease | undefined => this.activeRequestLease

  withRequestLease = <T>(lease: CodexSharedServerLease, run: () => T): T => {
    const previous = this.activeRequestLease
    this.activeRequestLease = lease
    try {
      return run()
    } finally {
      this.activeRequestLease = previous
    }
  }

  trackInterrupt(lease: CodexSharedServerLease, turnId: string): void {
    lease.recovery.unsettledInterrupts.add(turnId)
    const owners = this.unsettledInterruptOwners.get(turnId) ?? new Set<CodexSharedServerLease>()
    owners.add(lease)
    this.unsettledInterruptOwners.set(turnId, owners)
  }

  clearInterrupt(lease: CodexSharedServerLease, turnId: string): void {
    lease.recovery.unsettledInterrupts.delete(turnId)
    const owners = this.unsettledInterruptOwners.get(turnId)
    if (owners?.delete(lease) && owners.size === 0) {
      this.unsettledInterruptOwners.delete(turnId)
    }
  }

  trackServerRequest(lease: CodexSharedServerLease, id: number | string): void {
    const key = `${typeof id}:${id}`
    lease.recovery.pendingServerRequests.add(key)
    this.pendingRequestOwners.set(key, lease)
  }

  resolveServerRequest(id: number | string): boolean {
    const key = `${typeof id}:${id}`
    const owner = this.pendingRequestOwners.get(key)
    if (!owner) {
      return false
    }
    this.pendingRequestOwners.delete(key)
    return owner.recovery.pendingServerRequests.delete(key)
  }

  clearLease(lease: CodexSharedServerLease): void {
    for (const turnId of lease.recovery.unsettledInterrupts) {
      this.clearInterrupt(lease, turnId)
    }
    for (const key of lease.recovery.pendingServerRequests) {
      if (this.pendingRequestOwners.get(key) === lease) {
        this.pendingRequestOwners.delete(key)
      }
    }
    this.pendingRetirements.delete(lease)
    this.hungRequestsByLease.delete(lease)
    lease.recovery.clear()
  }

  releaseThreads(threads: readonly string[], isClaimed: (threadId: string) => boolean): void {
    if (threads.filter((id) => !isClaimed(id) && this.liveItemsByThread.delete(id)).length > 0) {
      this.server.turns.changed()
    }
  }

  observeNotification(method: string, params: unknown): void {
    this.server.turns.observe(method, params)
    const threadId = codexFrameThreadId(params)
    if (method === 'turn/completed') {
      let changed = false
      const turnId = codexTurnId(params)
      if (turnId) {
        for (const lease of this.unsettledInterruptOwners.get(turnId) ?? []) {
          changed = lease.recovery.unsettledInterrupts.delete(turnId) || changed
        }
        this.unsettledInterruptOwners.delete(turnId)
        const items = threadId ? this.liveItemsByThread.get(threadId) : undefined
        for (const [key, itemTurnId] of items ?? []) {
          if (itemTurnId === turnId || itemTurnId === null) {
            changed = (items?.delete(key) ?? false) || changed
          }
        }
        if (items?.size === 0 && threadId) {
          this.liveItemsByThread.delete(threadId)
        }
      }
      if (changed) {
        this.server.turns.changed()
      }
      return
    }
    if (!threadId) {
      return
    }
    if (method === 'thread/closed') {
      if (this.liveItemsByThread.delete(threadId)) {
        this.server.turns.changed()
      }
      return
    }
    const effect = classifyCodexSilentTurnNotification(method, params)
    if (effect.kind === 'tool-started') {
      const items = this.liveItemsByThread.get(threadId) ?? new Map<string, string | null>()
      items.set(effect.key, readCodexTurnId(params))
      this.liveItemsByThread.set(threadId, items)
    } else if (effect.kind === 'tool-completed') {
      const items = this.liveItemsByThread.get(threadId)
      if (items?.delete(effect.key)) {
        if (items.size === 0) {
          this.liveItemsByThread.delete(threadId)
        }
        this.server.turns.changed()
      }
    }
  }

  private canCloseQuarantinedLease(lease: CodexSharedServerLease, canCloseSelf: () => boolean) {
    return (
      canCloseSelf() &&
      !this.leaseHasProtectedWork(lease) &&
      lease.queue.pending === 0 &&
      !lease.restored &&
      !lease.readsFailed &&
      lease.pendingOpens.size === 0
    )
  }

  private isSiblingSafeToClose(other: CodexSharedServerLease): boolean {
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
      this.server.hasRunningTurn(threads) ||
      this.server.turns.anyStartPending(threads) ||
      threads.some((id) => (this.liveItemsByThread.get(id)?.size ?? 0) > 0)
    )
  }

  /** Synchronous same-tick safety predicate over every other lease before closing a shared server. */
  canCloseSafely(exceptLease?: CodexSharedServerLease): boolean {
    if (this.server.physicalConnection?.relay?.reattached === true) {
      return false
    }
    for (const other of this.server.leases) {
      if (other === exceptLease) {
        continue
      }
      const otherConsent = this.pendingRetirements.get(other)
      if (
        !(otherConsent
          ? this.canCloseQuarantinedLease(other, otherConsent)
          : this.isSiblingSafeToClose(other))
      ) {
        return false
      }
    }
    return true
  }

  private leaseHasProtectedWork(lease: CodexSharedServerLease): boolean {
    if (lease.recovery.pendingServerRequests.size > 0 || lease.recovery.hasProtectedWorkload) {
      return true
    }
    const threads = [...lease.threads, ...lease.abandonedThreads]
    return threads.some((id) => (this.liveItemsByThread.get(id)?.size ?? 0) > 0)
  }

  quarantineLease(lease: CodexSharedServerLease, canCloseSelf: () => boolean): void {
    this.server.draining = true
    lease.recovery.hasUnconfirmedTurn = true
    this.pendingRetirements.set(lease, canCloseSelf)
    this.tryCloseWhenSafe()
  }

  clearLeaseQuarantine(lease: CodexSharedServerLease): void {
    const wasRecovery = this.isRecoveryGeneration
    lease.recovery.hasUnconfirmedTurn = false
    this.pendingRetirements.delete(lease)
    if (wasRecovery && !this.isRecoveryGeneration) {
      this.server.onRecoveryCleared?.()
    }
  }

  onHangDetected(
    method: string,
    owner?: CodexSharedServerLease,
    pid?: number,
    request?: Promise<unknown>
  ): void {
    this.server.draining = true
    console.warn(
      `[codex-shared-server] pid ${pid ?? '?'} answered nothing after ${method}; draining for safe retirement`
    )
    if (owner && request) {
      const hung = this.hungRequestsByLease.get(owner) ?? new Set<Promise<unknown>>()
      hung.add(request)
      this.hungRequestsByLease.set(owner, hung)
      const prune = () =>
        hung.delete(request) && hung.size === 0 && this.hungRequestsByLease.get(owner) === hung
          ? this.hungRequestsByLease.delete(owner)
          : false
      request.then(prune, prune)
    }
    this.pendingHang = { lease: owner }
    this.tryCloseWhenSafe()
  }

  tryCloseWhenSafe(): void {
    const physical = this.server.physicalConnection
    if (this.server.exited || this.closing || !physical || physical.closed) {
      return
    }
    for (const lease of this.pendingRetirements.keys()) {
      if (!this.server.leases.has(lease)) {
        this.pendingRetirements.delete(lease)
      }
    }
    if (this.pendingRetirements.size > 0 && this.canCloseSafely()) {
      this.beginRetirementClose()
      return
    }
    if (this.pendingHang) {
      const { lease } = this.pendingHang
      const activeOwner = lease && this.server.leases.has(lease) ? lease : undefined
      const hungOpens = activeOwner ? this.hungRequestsByLease.get(activeOwner) : undefined
      const ownerSafe =
        !activeOwner ||
        (!this.leaseHasProtectedWork(activeOwner) &&
          activeOwner.queue.pending === 0 &&
          [...activeOwner.pendingOpens].every((open) => hungOpens?.has(open) ?? false) &&
          activeOwner.recovery.unsettledInterrupts.size === 0 &&
          !this.server.hasRunningTurn([...activeOwner.threads, ...activeOwner.abandonedThreads]))
      if (ownerSafe && this.canCloseSafely(activeOwner)) {
        this.beginRetirementClose()
      }
    }
  }

  private beginRetirementClose(): void {
    this.retiring = true
    this.closing = true
    void this.server
      .requestRetirementClose()
      .catch(() => false)
      .then((proven) => {
        if (!proven && !this.server.exited) {
          this.closing = false
        }
      })
  }

  async stopIfAlone(lease: CodexSharedServerLease, pid?: number): Promise<void> {
    this.server.draining = true
    const others =
      [...this.server.leases].some((other) => other !== lease) ||
      this.server.physicalConnection?.relay?.reattached === true
    if (others || !this.server.physicalConnection) {
      console.warn(`[codex-shared-server] pid ${pid ?? '?'}: chat work outlived cleanup`)
      return
    }
    await this.server.physicalConnection.close()
  }

  clear(): void {
    this.pendingRetirements.clear()
    this.hungRequestsByLease.clear()
    this.pendingHang = null
    this.liveItemsByThread.clear()
    this.unsettledInterruptOwners.clear()
    this.pendingRequestOwners.clear()
  }
}
