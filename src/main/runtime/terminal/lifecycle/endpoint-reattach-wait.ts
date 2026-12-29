import { TerminalHandleStaleError } from '../terminal-write-error'
import { setTimeout as delay } from 'node:timers/promises'
import type { MainDaemonAttachments } from './main-daemon-attachments'
import type { PtyLifecycleGenerations } from './pty-lifecycle-generations'

// Covers a daemon reconnect plus the attach; past it the write proceeds and is refused as before.
const ENDPOINT_REATTACH_INPUT_WAIT_MS = 10_000

/** Holds input while main re-attaches a PTY whose daemon endpoint was lost. */
export class EndpointReattachWait {
  constructor(
    private readonly attachments: MainDaemonAttachments,
    private readonly generations: PtyLifecycleGenerations
  ) {}

  /** Input waits, bounded, for main's in-flight re-attach after an endpoint loss instead of being refused. */
  async wait(
    ptyId: string | undefined,
    { signal, arrivedAt }: { signal?: AbortSignal; arrivedAt?: number }
  ): Promise<void> {
    const reattach = ptyId === undefined ? undefined : this.attachments.pendingReattach(ptyId)
    if (ptyId === undefined || !reattach) {
      return
    }
    const generation = this.generations.of(ptyId)
    // From arrival or the re-attach's start, whichever is later: frames queued behind one stuck re-attach share its bound.
    const waitFrom = Math.max(
      arrivedAt ?? performance.now(),
      this.attachments.reattachPendingSince(ptyId) ?? 0
    )
    await this.settle(ptyId, reattach, waitFrom, signal)
    if (signal?.aborted) {
      // A cancelled send must not be written once the terminal is back.
      throw new Error('request_aborted')
    }
    // Input held for one process must not reach a process that replaced it under the same id.
    if (this.generations.of(ptyId) !== generation) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
  }

  private async settle(
    ptyId: string,
    first: Promise<boolean>,
    waitFrom: number,
    signal?: AbortSignal
  ): Promise<void> {
    const deadline = waitFrom + ENDPOINT_REATTACH_INPUT_WAIT_MS
    // A further loss mid-attach starts another attempt; keep waiting within the same bound.
    let reattach: Promise<boolean> | undefined = first
    while (reattach) {
      const remainingMs = deadline - performance.now()
      if (remainingMs <= 0) {
        return
      }
      const stopWaiting = new AbortController()
      const waitSignal = signal ? AbortSignal.any([signal, stopWaiting.signal]) : stopWaiting.signal
      const settled = await Promise.race([
        reattach.then(() => true),
        delay(remainingMs, false, { signal: waitSignal }).catch(() => false)
      ])
      stopWaiting.abort()
      if (!settled) {
        return
      }
      reattach = this.attachments.pendingReattach(ptyId)
    }
  }
}
