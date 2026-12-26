import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { RetryKeptAgent } from '../startup/structured-agent-session-kept-agent'

const REATTACH_CONCURRENCY = 4
/** An agent its daemon start holds but that never attaches is left to the chat's next send. */
const MAX_REATTACHES = 5

type KeptOpenRun = { since: number; reattaches: number }

export type StructuredAgentSessionKeptReattachesInput = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  reattachKept: (
    sessionId: string,
    open: StructuredAgentSessionHostSession
  ) => ReturnType<RetryKeptAgent>
  settleGone: (
    sessionId: string,
    open: StructuredAgentSessionHostSession,
    since: number
  ) => Promise<void>
  /** Whether the open chat still waits on its daemon start after a failed reattach. */
  waitAgain: (sessionId: string, open: StructuredAgentSessionHostSession) => boolean
  release: (sessionId: string) => void
  warn: (sessionId: string, error: unknown) => void
}

/** Reattaches kept agents whose launch reattach failed, a few at a time across all daemon starts. */
export class StructuredAgentSessionKeptReattaches {
  /** What each open found, for a chat that starts waiting only after its reattach failed. */
  private readonly runs = new WeakMap<StructuredAgentSessionHostSession, KeptOpenRun>()
  private readonly slots = new PrioritySemaphore(REATTACH_CONCURRENCY)

  constructor(private readonly input: StructuredAgentSessionKeptReattachesInput) {}

  openedSince(open: StructuredAgentSessionHostSession): number {
    return this.runOf(open).since
  }

  /** Without another reattach, nothing this agent does or ends reaches the chat. */
  async reattach(id: string, open: StructuredAgentSessionHostSession): Promise<void> {
    const free = await this.slots.acquire(0)
    try {
      await this.reattachNow(id, open)
    } finally {
      free()
    }
  }

  private runOf(open: StructuredAgentSessionHostSession): KeptOpenRun {
    let run = this.runs.get(open)
    if (!run) {
      run = { since: open.journal.cursor().sequence + 1, reattaches: 0 }
      this.runs.set(open, run)
    }
    return run
  }

  private async reattachNow(id: string, open: StructuredAgentSessionHostSession): Promise<void> {
    if (this.input.sessions.get(id) !== open) {
      return
    }
    const run = this.runOf(open)
    if (run.reattaches >= MAX_REATTACHES) {
      this.input.release(id)
      return
    }
    const outcome = await this.input
      .reattachKept(id, open)
      .catch((error: unknown) => this.input.warn(id, error))
    // A chat closed and reopened meanwhile has its own wait, which this attempt must not end.
    if (outcome === 'busy' || this.input.sessions.get(id) !== open) {
      return
    }
    run.reattaches += 1
    if (outcome === 'gone') {
      await this.input.settleGone(id, open, run.since)
    } else if (
      outcome === 'attached' ||
      outcome === 'superseded' ||
      outcome === 'failed' ||
      !this.input.waitAgain(id, open)
    ) {
      this.input.release(id)
    }
  }
}
