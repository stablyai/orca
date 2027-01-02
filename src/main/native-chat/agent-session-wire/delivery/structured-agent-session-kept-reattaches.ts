import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { keptProviderRelayAttachTimedOut } from '../../../provider-relay/provider-relay-kept-rebind'
import { keptProviderRelay } from '../../../provider-relay/provider-relay-launch-inventory'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { RetryKeptAgent } from '../startup/structured-agent-session-kept-agent'

const REATTACH_CONCURRENCY = 4
/** An agent that refuses its reattach is left to the chat's next send; one timed out isn't counted. */
const MAX_REATTACHES = 5

type KeptOpenRun = {
  since: number
  reattaches: number
  /** All of them, for its place in the queue. */
  timeouts: number
  /** Its start last said kept, and the reattach after that timed out. */
  timedOut: boolean
}

type StructuredAgentSessionKeptReattachesInput = {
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
  /** Asked once the chat is released, or mail sent again at once would wait for nothing. */
  returnMail: (sessionId: string, open: StructuredAgentSessionHostSession) => Promise<void>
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

  timedOut(open: StructuredAgentSessionHostSession): boolean {
    return this.runOf(open).timedOut
  }

  /** Its start no longer says kept, so a busy stream is not what the chat waits for. */
  notKept(open: StructuredAgentSessionHostSession): void {
    this.runOf(open).timedOut = false
  }

  /** Without another reattach, nothing this agent does or ends reaches the chat. */
  async reattach(id: string, open: StructuredAgentSessionHostSession): Promise<void> {
    // Those that keep timing out hold a slot for 10 s each, so every other chat goes first.
    const launchTimedOut = keptProviderRelayAttachTimedOut(keptProviderRelay(id)?.info.relayId)
    const free = await this.slots.acquire(Math.max(this.runOf(open).timeouts, +launchTimedOut))
    try {
      await this.reattachNow(id, open)
    } finally {
      free()
    }
  }

  private runOf(open: StructuredAgentSessionHostSession): KeptOpenRun {
    let run = this.runs.get(open)
    if (!run) {
      run = {
        since: open.journal.cursor().sequence,
        reattaches: 0,
        timeouts: 0,
        timedOut: false
      }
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
      await this.input.returnMail(id, open)
      return
    }
    const outcome = await this.input
      .reattachKept(id, open)
      .catch((error: unknown) => this.input.warn(id, error))
    // A chat closed and reopened meanwhile has its own wait, which this attempt must not end.
    if (outcome === 'busy' || this.input.sessions.get(id) !== open) {
      return
    }
    run.timedOut = outcome === 'timed-out'
    if (outcome === 'timed-out') {
      run.timeouts += 1
    } else {
      run.reattaches += 1
    }
    if (outcome === 'gone') {
      await this.input.settleGone(id, open, run.since)
    } else if (outcome === 'attached' || outcome === 'superseded') {
      this.input.release(id)
    } else if (outcome === 'failed' || !this.input.waitAgain(id, open)) {
      this.input.release(id)
      await this.input.returnMail(id, open)
    }
  }
}
