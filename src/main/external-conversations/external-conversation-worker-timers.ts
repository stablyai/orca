// One-shot deadline timer (6h overall / 15m unverifiable) and scoped remote-fallback poll timer.
import type { ConversationEventsDeps } from './external-conversation-events'

// Scoped fallback cadence ONLY for remote hosts lacking complete push notices.
export const CONVERSATION_WORKERS_POLL_MS = 10_000
// A worker that never settles cannot keep a conversation working past this after the bot's last turn.
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
// Lost contact is no exit, but a host that never answers again cannot hold the conversation either.
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

export type WorkerDeadlineEntry = {
  open: boolean
  since: number
  unverifiableSince: number | null
}

export function workerDeadlineExpired(entry: WorkerDeadlineEntry, now: number): boolean {
  return (
    now - entry.since >= CONVERSATION_WORKERS_MAX_RUNNING_MS ||
    (entry.unverifiableSince !== null &&
      now - entry.unverifiableSince >= CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
  )
}

export class ConversationWorkerTimers {
  private deadlineTimer: { at: number; cancel: () => void } | null = null
  private remotePollTimer: { cancel: () => void } | null = null

  constructor(private readonly clock: Pick<ConversationEventsDeps, 'setTimer' | 'now'>) {}

  sync(
    entries: Iterable<WorkerDeadlineEntry>,
    hasRemotePollPanes: boolean,
    onDeadlineExpired: () => void,
    onRemotePoll: () => void
  ): void {
    this.syncDeadline(entries, onDeadlineExpired)
    this.syncRemotePoll(hasRemotePollPanes, onRemotePoll)
  }

  clear(): void {
    this.deadlineTimer?.cancel()
    this.deadlineTimer = null
    this.remotePollTimer?.cancel()
    this.remotePollTimer = null
  }

  private syncDeadline(entries: Iterable<WorkerDeadlineEntry>, onExpired: () => void): void {
    let earliest: number | null = null
    for (const entry of entries) {
      if (!entry.open) {
        continue
      }
      const overall = entry.since + CONVERSATION_WORKERS_MAX_RUNNING_MS
      const deadline =
        entry.unverifiableSince !== null
          ? Math.min(overall, entry.unverifiableSince + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
          : overall
      earliest = earliest === null ? deadline : Math.min(earliest, deadline)
    }
    if (earliest === null) {
      this.deadlineTimer?.cancel()
      this.deadlineTimer = null
      return
    }
    if (this.deadlineTimer && this.deadlineTimer.at === earliest) {
      return
    }
    this.deadlineTimer?.cancel()
    const timer = this.clock.setTimer(
      () => {
        this.deadlineTimer = null
        onExpired()
      },
      Math.max(0, earliest - this.clock.now())
    )
    this.deadlineTimer = { at: earliest, cancel: timer.cancel }
  }

  // Only open conversations with workers on remote hosts lacking push notices are polled.
  private syncRemotePoll(hasRemotePollPanes: boolean, onPoll: () => void): void {
    if (!hasRemotePollPanes) {
      this.remotePollTimer?.cancel()
      this.remotePollTimer = null
      return
    }
    if (this.remotePollTimer) {
      return
    }
    this.remotePollTimer = this.clock.setTimer(() => {
      this.remotePollTimer = null
      onPoll()
    }, CONVERSATION_WORKERS_POLL_MS)
  }
}
