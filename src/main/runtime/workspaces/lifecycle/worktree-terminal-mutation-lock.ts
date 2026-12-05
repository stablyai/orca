import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../../../shared/concurrency/abort-signal-reason'

/** Shared spawns avoid serial multi-tab startup; exclusive sleep/adoption fences mutations. Once an exclusive waiter queues, later spawns wait so sleep cannot starve. */
/** shared permits parallel spawns; exclusive sleep/adoption cannot interleave with spawns or each other. */
export type WorktreeTerminalMutationKind = 'shared' | 'exclusive'

type Waiter = {
  kind: WorktreeTerminalMutationKind
  grant: () => void
  previous?: Waiter
  next?: Waiter
}

type LockEntry = {
  activeSpawns: number
  activeSleep: boolean
  first?: Waiter
  last?: Waiter
  exclusiveWaiters: number
}

export const WORKTREE_TERMINAL_SLEEP_TIMEOUT_ERROR = 'terminal_worktree_sleep_timeout'

export class WorktreeTerminalMutationLock {
  private readonly entries = new Map<string, LockEntry>()

  hasActiveSpawns(key: string): boolean {
    return (this.entries.get(key)?.activeSpawns ?? 0) > 0
  }

  /** Expose entry count so tests detect leaked per-workspace locks. */
  get trackedKeyCount(): number {
    return this.entries.size
  }

  async acquire(
    key: string,
    kind: WorktreeTerminalMutationKind,
    deadline?: number,
    signal?: AbortSignal
  ): Promise<() => void> {
    throwIfSignalAborted(signal)
    const entry: LockEntry = this.entries.get(key) ?? {
      activeSpawns: 0,
      activeSleep: false,
      exclusiveWaiters: 0
    }
    this.entries.set(key, entry)

    if (this.canGrantImmediately(entry, kind)) {
      this.markActive(entry, kind)
      return this.createRelease(key, entry, kind)
    }

    const remaining = deadline === undefined ? undefined : deadline - Date.now()
    if (remaining !== undefined && remaining <= 0) {
      throw new Error(WORKTREE_TERMINAL_SLEEP_TIMEOUT_ERROR)
    }

    return new Promise<() => void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancel = (error: Error): void => {
        this.unlink(entry, waiter)
        cleanup()
        reject(error)
        this.drain(key, entry)
      }
      const onAbort = signal ? () => cancel(abortSignalReason(signal)) : undefined
      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
        }
        if (onAbort) {
          signal?.removeEventListener('abort', onAbort)
        }
      }
      const waiter: Waiter = {
        kind,
        previous: entry.last,
        grant: () => {
          cleanup()
          resolve(this.createRelease(key, entry, kind))
        }
      }
      if (entry.last) {
        entry.last.next = waiter
      } else {
        entry.first = waiter
      }
      entry.last = waiter
      if (kind === 'exclusive') {
        entry.exclusiveWaiters++
      }
      if (onAbort) {
        signal?.addEventListener('abort', onAbort, { once: true })
      }
      if (remaining !== undefined) {
        timer = setTimeout(
          () => cancel(new Error(WORKTREE_TERMINAL_SLEEP_TIMEOUT_ERROR)),
          remaining
        )
        timer.unref?.()
      }
    })
  }

  private unlink(entry: LockEntry, waiter: Waiter): void {
    if (waiter.previous) {
      waiter.previous.next = waiter.next
    } else {
      entry.first = waiter.next
    }
    if (waiter.next) {
      waiter.next.previous = waiter.previous
    } else {
      entry.last = waiter.previous
    }
    waiter.next = waiter.previous = undefined
    if (waiter.kind === 'exclusive') {
      entry.exclusiveWaiters--
    }
  }

  private canGrantImmediately(entry: LockEntry, kind: WorktreeTerminalMutationKind): boolean {
    if (entry.activeSleep) {
      return false
    }
    if (kind === 'exclusive') {
      return entry.activeSpawns === 0 && !entry.first
    }
    // Writer preference: a queued exclusive blocks later shared acquires.
    return entry.exclusiveWaiters === 0
  }

  private markActive(entry: LockEntry, kind: WorktreeTerminalMutationKind): void {
    if (kind === 'exclusive') {
      entry.activeSleep = true
      return
    }
    entry.activeSpawns += 1
  }

  private createRelease(
    key: string,
    entry: LockEntry,
    kind: WorktreeTerminalMutationKind
  ): () => void {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      if (kind === 'exclusive') {
        entry.activeSleep = false
      } else {
        entry.activeSpawns = Math.max(0, entry.activeSpawns - 1)
      }
      this.drain(key, entry)
    }
  }

  private drain(key: string, entry: LockEntry): void {
    // Granting a sleep sets activeSleep, which ends the loop on the next test.
    while (!entry.activeSleep && entry.first) {
      const next = entry.first
      if (next.kind === 'exclusive' && entry.activeSpawns > 0) {
        break
      }
      this.unlink(entry, next)
      this.markActive(entry, next.kind)
      next.grant()
    }
    if (entry.activeSpawns === 0 && !entry.activeSleep && !entry.first) {
      if (this.entries.get(key) === entry) {
        this.entries.delete(key)
      }
    }
  }
}
