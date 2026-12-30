import type { ApplyLayoutResult, LayoutQueueEntry, PtyLayoutTarget } from './terminal-layout-state'

export type TerminalLayoutQueueHost = {
  /** False once the PTY has exited. */
  acceptsLayout(ptyId: string): boolean
  isCurrentModeChoice(ptyId: string, modeChoice: symbol): boolean
  apply(ptyId: string, target: PtyLayoutTarget): Promise<ApplyLayoutResult>
}

/** Applies each PTY's layouts one at a time, so resize awaits cannot reorder wire seq. */
export class TerminalLayoutQueue {
  private readonly queues = new Map<string, LayoutQueueEntry>()

  constructor(private readonly host: TerminalLayoutQueueHost) {}

  enqueue(ptyId: string, target: PtyLayoutTarget, modeChoice?: symbol): Promise<ApplyLayoutResult> {
    // Missing layout means exit unless this is the first subscribe transition.
    if (!this.host.acceptsLayout(ptyId)) {
      return Promise.resolve({ ok: false, reason: 'pty-exited' })
    }

    let entry = this.queues.get(ptyId)
    if (!entry) {
      entry = { running: null, pending: [] }
      this.queues.set(ptyId, entry)
    }
    const queue = entry

    return new Promise<ApplyLayoutResult>((resolve) => {
      if (!queue.running) {
        queue.running = this.runSlot(ptyId, target, [resolve], modeChoice)
        return
      }
      const tail = queue.pending.at(-1)
      if (tail && tail.modeChoice === modeChoice && coalescesWith(tail.target, target)) {
        tail.target = target
        tail.waiters.push(resolve)
        return
      }
      queue.pending.push({ target, waiters: [resolve], modeChoice })
    })
  }

  /** Settles queued layout work as pty-exited; the running slot settles its own waiters. */
  drop(ptyId: string): void {
    const queue = this.queues.get(ptyId)
    this.queues.delete(ptyId)
    for (const { waiters } of queue?.pending ?? []) {
      for (const waiter of waiters) {
        waiter({ ok: false, reason: 'pty-exited' })
      }
    }
  }

  private async runSlot(
    ptyId: string,
    target: PtyLayoutTarget,
    waiters: ((r: ApplyLayoutResult) => void)[],
    modeChoice?: symbol
  ): Promise<ApplyLayoutResult> {
    let result: ApplyLayoutResult
    try {
      result =
        modeChoice && !this.host.isCurrentModeChoice(ptyId, modeChoice)
          ? { ok: false, reason: 'resize-failed' }
          : await this.host.apply(ptyId, target)
    } catch (err) {
      // Synchronous notifier/map failures must not jam the queue even though applyLayout already catches resize errors.
      console.error('[layout] applyLayout threw', { ptyId, err })
      result = { ok: false, reason: 'resize-failed' }
    }
    for (const w of waiters) {
      w(result)
    }

    const queue = this.queues.get(ptyId)
    if (!queue) {
      return result
    }
    const next = queue.pending.shift()
    if (next) {
      queue.running = this.runSlot(ptyId, next.target, next.waiters, next.modeChoice)
    } else {
      queue.running = null
      // Drop empty queues so short-lived PTYs do not accumulate entries.
      this.queues.delete(ptyId)
    }
    return result
  }

  hasPendingPhoneFit(ptyId: string): boolean {
    return this.queues.get(ptyId)?.pending.some(({ target }) => target.kind === 'phone') === true
  }
}

// Coalesce viewport ticks only for the same kind/owner; append mode, floor and owner changes to preserve fairness.
function coalescesWith(prev: PtyLayoutTarget, next: PtyLayoutTarget): boolean {
  if (prev.kind !== next.kind) {
    return false
  }
  if (prev.kind === 'phone' && next.kind === 'phone') {
    return prev.ownerClientId === next.ownerClientId
  }
  if (prev.kind === 'remote-desktop' && next.kind === 'remote-desktop') {
    // Why: each owner's claim promise gates its following input. Sharing a
    // waiter across owners could release A's input only after B's grid lands.
    return prev.ownerSubscriptionKey === next.ownerSubscriptionKey
  }
  return true
}
