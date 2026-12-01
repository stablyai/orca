import { readCodexTurnId } from '../codex-structured-thread-facts'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { codexFrameThreadId, codexTurnId } from './codex-shared-server-frames'
import type { CodexHungRequestEntry } from './codex-shared-server-hang-watch'
import { classifyCodexSharedLiveItemNotification } from './codex-shared-server-live-item-classifier'
import { canCloseAllSharedServerLeases } from './codex-shared-server-safe-close-predicate'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerTurns } from './codex-shared-server-turns'

type LiveItemHold = { readonly turnId: string | null; readonly survivesTurn: boolean }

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
  private activeRequestPromise: Promise<unknown> | undefined
  /** threadId -> (itemKey -> hold), cleared on item/turn/thread/lease settlement. */
  private readonly liveItemsByThread = new Map<string, Map<string, LiveItemHold>>()
  private readonly unsettledInterruptOwners = new Map<string, Set<CodexSharedServerLease>>()
  private readonly pendingRequestOwners = new Map<string, CodexSharedServerLease>()
  private readonly pendingRetirements = new Map<CodexSharedServerLease, () => boolean>()
  private hang: 'batching' | 'pending' | undefined
  private readonly hungRequestsByLease = new Map<CodexSharedServerLease, Set<Promise<unknown>>>()

  constructor(private readonly server: RetirementServer) {}

  get isRetiring(): boolean {
    return this.retiring
  }

  get isRecoveryGeneration(): boolean {
    return this.pendingRetirements.size > 0 || this.hang !== undefined || this.retiring
  }

  markRetiring(): void {
    this.retiring = true
  }

  currentRequestLease = (): CodexSharedServerLease | undefined => this.activeRequestLease
  currentRequestPromise = (): Promise<unknown> | undefined => this.activeRequestPromise

  withRequestLease = <T>(
    lease: CodexSharedServerLease,
    run: () => T,
    outerPromise?: Promise<unknown>
  ): T => {
    const previousLease = this.activeRequestLease
    const previousPromise = this.activeRequestPromise
    this.activeRequestLease = lease
    this.activeRequestPromise = outerPromise
    try {
      return run()
    } finally {
      this.activeRequestLease = previousLease
      this.activeRequestPromise = previousPromise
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
    const wasRecovery = this.isRecoveryGeneration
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
    if (wasRecovery && !this.isRecoveryGeneration) {
      this.server.onRecoveryCleared?.()
    }
  }

  releaseThreads(threads: readonly string[], isClaimed: (threadId: string) => boolean): void {
    let changed = false
    for (const threadId of threads) {
      if (!isClaimed(threadId) && this.liveItemsByThread.delete(threadId)) {
        changed = true
      }
    }
    if (changed) {
      this.server.turns.changed()
    }
  }

  observeNotification(method: string, params: unknown): void {
    this.server.turns.observe(method, params)
    const threadId = codexFrameThreadId(params)
    if (method === 'turn/completed') {
      this.observeTurnCompleted(threadId, codexTurnId(params))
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
    const effect = classifyCodexSharedLiveItemNotification(method, params)
    if (effect?.kind === 'tool-started') {
      const items = this.liveItemsByThread.get(threadId) ?? new Map<string, LiveItemHold>()
      items.set(effect.key, {
        turnId: readCodexTurnId(params),
        survivesTurn: effect.survivesTurn
      })
      this.liveItemsByThread.set(threadId, items)
    } else if (effect?.kind === 'tool-completed') {
      const items = this.liveItemsByThread.get(threadId)
      if (items?.delete(effect.key)) {
        if (items.size === 0) {
          this.liveItemsByThread.delete(threadId)
        }
        this.server.turns.changed()
      }
    }
  }

  private observeTurnCompleted(threadId: string | null, turnId: string | null): void {
    if (!turnId) {
      return
    }
    let changed = false
    const owners = this.unsettledInterruptOwners.get(turnId)
    if (owners) {
      this.unsettledInterruptOwners.delete(turnId)
      for (const lease of owners) {
        if (lease.recovery.unsettledInterrupts.delete(turnId)) {
          changed = true
        }
      }
    }
    const items = threadId ? this.liveItemsByThread.get(threadId) : undefined
    if (items) {
      for (const [key, item] of items) {
        if (!item.survivesTurn && (item.turnId === turnId || item.turnId === null)) {
          items.delete(key)
          changed = true
        }
      }
      if (items.size === 0 && threadId) {
        this.liveItemsByThread.delete(threadId)
      }
    }
    if (changed) {
      this.server.turns.changed()
    }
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

  onSilenceDetected(): void {
    this.server.draining = true
    this.hang = 'batching'
  }

  onHangDetected(
    method: string,
    entries: readonly CodexHungRequestEntry<CodexSharedServerLease>[],
    pid?: number
  ): void {
    this.server.draining = true
    this.hang = 'pending'
    console.warn(
      `[codex-shared-server] pid ${pid ?? '?'} answered nothing after ${method}; draining for safe retirement`
    )
    for (const { owner, request } of entries) {
      if (!owner || !this.server.leases.has(owner)) {
        continue
      }
      const hung = this.hungRequestsByLease.get(owner) ?? new Set<Promise<unknown>>()
      this.hungRequestsByLease.set(owner, hung)
      if (!hung.has(request)) {
        hung.add(request)
        const prune = (): void => {
          const current = this.hungRequestsByLease.get(owner)
          if (current?.delete(request) && current.size === 0) {
            this.hungRequestsByLease.delete(owner)
          }
        }
        void request.then(prune, (error: unknown) => {
          if (!(error instanceof CodexAppServerTimeoutError)) {
            prune()
          }
        })
      }
    }
    this.tryCloseWhenSafe()
  }

  tryCloseWhenSafe(): void {
    const physical = this.server.physicalConnection
    if (
      this.server.exited ||
      this.closing ||
      this.hang === 'batching' ||
      !physical ||
      physical.closed
    ) {
      return
    }
    for (const lease of this.pendingRetirements.keys()) {
      if (!this.server.leases.has(lease)) {
        this.pendingRetirements.delete(lease)
      }
    }
    if (
      (this.pendingRetirements.size > 0 || this.hang === 'pending') &&
      canCloseAllSharedServerLeases(
        {
          leases: this.server.leases,
          turns: this.server.turns,
          physicalConnection: physical,
          pendingRetirements: this.pendingRetirements,
          hungRequestsByLease: this.hungRequestsByLease,
          liveItemsByThread: this.liveItemsByThread,
          hasRunningTurn: this.server.hasRunningTurn
        },
        this.hang === 'pending'
      )
    ) {
      this.beginRetirementClose()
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
          this.retiring = false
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
    this.hang = undefined
    this.hungRequestsByLease.clear()
    this.liveItemsByThread.clear()
    this.unsettledInterruptOwners.clear()
    this.pendingRequestOwners.clear()
  }
}
