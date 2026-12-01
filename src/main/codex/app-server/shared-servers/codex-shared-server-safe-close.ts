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
}

/** Per-lease recovery state read synchronously by CodexSharedServerRetirement. */
export class CodexSharedLeaseRecovery {
  readonly unsettledInterrupts = new Set<string>()
  readonly pendingServerRequests = new Set<string>()
  hasUnconfirmedTurn = false
  private protectedWorkloadCheck: (() => boolean) | null = null

  get hasProtectedWorkload(): boolean {
    return this.protectedWorkloadCheck?.() === true
  }

  setProtectedWorkload(check: () => boolean): void {
    this.protectedWorkloadCheck = check
  }

  addServerRequest(id: number | string): void {
    this.pendingServerRequests.add(`${typeof id}:${id}`)
  }

  resolveServerRequest(id: number | string): boolean {
    return this.pendingServerRequests.delete(`${typeof id}:${id}`)
  }

  clear(): void {
    this.pendingServerRequests.clear()
    this.unsettledInterrupts.clear()
    this.hasUnconfirmedTurn = false
  }
}

/** Tracks live sibling work and evaluates the synchronous same-tick safe-close predicate. */
export class CodexSharedServerRetirement {
  private closing = false
  private activeRequestLease: CodexSharedServerLease | undefined
  private readonly liveItemsByThread = new Map<string, Set<string>>()
  private readonly pendingRetirements = new Map<CodexSharedServerLease, () => boolean>()
  private pendingHang: { lease: CodexSharedServerLease | undefined } | null = null

  constructor(private readonly server: RetirementServer) {}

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

  observeNotification(method: string, params: unknown): void {
    this.server.turns.observe(method, params)
    const threadId = codexFrameThreadId(params)
    if (method === 'turn/completed') {
      const turnId = codexTurnId(params)
      if (turnId) {
        let cleared = false
        for (const lease of this.server.leases) {
          if (lease.recovery.unsettledInterrupts.delete(turnId)) {
            cleared = true
          }
        }
        if (cleared) {
          this.server.turns.changed()
        }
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
      const items = this.liveItemsByThread.get(threadId) ?? new Set<string>()
      items.add(effect.key)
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

  /** Synchronous same-tick safety predicate over every other lease before closing a shared server. */
  canCloseSafely(exceptLease?: CodexSharedServerLease): boolean {
    if (this.server.physicalConnection?.relay?.reattached === true) {
      return false
    }
    for (const other of this.server.leases) {
      if (other === exceptLease) {
        continue
      }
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
      if (
        this.server.hasRunningTurn(threads) ||
        this.server.turns.anyStartPending(threads) ||
        threads.some((id) => (this.liveItemsByThread.get(id)?.size ?? 0) > 0)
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
    lease.recovery.hasUnconfirmedTurn = false
    this.pendingRetirements.delete(lease)
  }

  onHangDetected(method: string, owner: CodexSharedServerLease | undefined, pid?: number): void {
    this.server.draining = true
    console.warn(
      `[codex-shared-server] pid ${pid ?? '?'} answered nothing after ${method}; draining for safe retirement`
    )
    this.pendingHang = { lease: owner }
    this.tryCloseWhenSafe()
  }

  tryCloseWhenSafe(): void {
    const physical = this.server.physicalConnection
    if (this.server.exited || this.closing || !physical || physical.closed) {
      return
    }
    for (const [lease, canCloseSelf] of this.pendingRetirements) {
      if (!this.server.leases.has(lease)) {
        this.pendingRetirements.delete(lease)
        continue
      }
      if (canCloseSelf() && this.canCloseSafely(lease)) {
        this.closing = true
        void physical.close()
        return
      }
    }
    if (this.pendingHang) {
      const { lease } = this.pendingHang
      const activeOwner = lease && this.server.leases.has(lease) ? lease : undefined
      if (
        (!activeOwner || !this.leaseHasProtectedWork(activeOwner)) &&
        this.canCloseSafely(activeOwner)
      ) {
        this.closing = true
        void physical.close()
      }
    }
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
    this.pendingHang = null
    this.liveItemsByThread.clear()
  }
}
