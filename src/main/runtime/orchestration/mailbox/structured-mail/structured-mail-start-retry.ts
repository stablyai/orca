import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'

/** Bounded exponential backoff for transient start/transport rejections (0 steady-idle wakeups once settled or capped). */
export const DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS: readonly number[] = [
  10_000, 30_000, 90_000, 270_000, 600_000
]

type MailboxRetryState = {
  sessionId: string
  /** Total retry backoffs scheduled for this mailbox since last acceptance/forget (shared across refused and rejected). */
  attempts: number
  deadline: number | null
  mode: 'rejected' | 'refused' | null
}

/** Schedules bounded retries when a chat transiently fails to start or admit structured mail. */
export class StructuredMailStartRetry {
  private readonly states = new Map<string, MailboxRetryState>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly delays: readonly number[]

  constructor(
    private readonly recheck: (mailboxHandle: string) => void,
    delaysMs: readonly number[] = DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS
  ) {
    this.delays = delaysMs
  }

  /** Whether a transiently rejected send is due to resend now; schedules the next backoff if not yet due. */
  due(row: StructuredMailSendRow, now = Date.now()): boolean {
    const state = this.stateFor(row.mailbox_handle, row.session_id)
    if (state.deadline !== null) {
      if (now >= state.deadline) {
        this.clearDeadline(row.mailbox_handle)
        return true
      }
      this.armTimer(row.mailbox_handle, state.deadline, now)
      return false
    }
    if (state.attempts >= this.delays.length) {
      return false
    }
    state.deadline = now + this.delays[state.attempts]!
    state.attempts += 1
    state.mode = 'rejected'
    this.armTimer(row.mailbox_handle, state.deadline, now)
    return false
  }

  /** After settlement: drop rejected-only retry state when nothing remains transiently rejected. */
  keepOnlyRejected(
    mailboxHandle: string,
    rows: readonly StructuredMailSendRow[],
    now = Date.now()
  ): void {
    const state = this.states.get(mailboxHandle)
    if (!state) {
      return
    }
    if (rows.length === 0) {
      if (
        state.mode === 'rejected' ||
        (state.mode === 'refused' && state.deadline !== null && now >= state.deadline)
      ) {
        this.clearDeadline(mailboxHandle)
      }
      return
    }
    if (state.deadline !== null) {
      this.armTimer(mailboxHandle, state.deadline, now)
    } else {
      this.clearTimer(mailboxHandle)
    }
  }

  /** Schedule a bounded retry for a transient pre-admission refusal (e.g. unattached or refused while waking). */
  scheduleRefused(mailboxHandle: string, sessionId: string, now = Date.now()): boolean {
    const state = this.stateFor(mailboxHandle, sessionId)
    if (state.deadline !== null && now < state.deadline) {
      this.armTimer(mailboxHandle, state.deadline, now)
      return true
    }
    if (state.attempts >= this.delays.length) {
      state.deadline = null
      state.mode = null
      this.clearTimer(mailboxHandle)
      return false
    }
    state.deadline = now + this.delays[state.attempts]!
    state.attempts += 1
    state.mode = 'refused'
    this.armTimer(mailboxHandle, state.deadline, now)
    return true
  }

  /** Clear pending retry deadline once a fresh send is admitted, preserving non-zero attempt budget until acceptance. */
  clearDeadline(mailboxHandle: string): void {
    const state = this.states.get(mailboxHandle)
    if (!state) {
      return
    }
    if (state.attempts === 0) {
      this.forget(mailboxHandle)
      return
    }
    state.deadline = null
    state.mode = null
    this.clearTimer(mailboxHandle)
  }

  /** A person's Retry: the next settle resends now, the old timer cleared and the budget unchanged.
   *  Mode `rejected` lets keepOnlyRejected drop the deadline when nothing turns out retryable. Only
   *  this session's live state, so a forgotten or restarted mailbox is never revived. */
  retryNow(mailboxHandle: string, sessionId: string, now = Date.now()): boolean {
    const state = this.states.get(mailboxHandle)
    if (state?.sessionId !== sessionId) {
      return false
    }
    this.clearTimer(mailboxHandle)
    state.deadline = now
    state.mode = 'rejected'
    return true
  }

  /** Reset the retry attempt budget once a send is accepted; preserves any active deadline for other rejected cards. */
  noteAccepted(mailboxHandle: string): void {
    const state = this.states.get(mailboxHandle)
    if (!state) {
      return
    }
    if (state.deadline === null) {
      this.forget(mailboxHandle)
      return
    }
    state.attempts = 0
  }

  /** Settlement hooks bound to one mailbox pass; returns undefined for restored mailboxes that must not auto-start. */
  forMailbox(
    mailboxHandle: string,
    mailHeld?: (sessionId: string) => boolean,
    restoredBlocked = false
  ) {
    if (restoredBlocked) {
      return undefined
    }
    const passNow = Date.now()
    let firedThisPass = false
    return {
      due: (row: StructuredMailSendRow) => {
        if (mailHeld?.(row.session_id)) {
          return false
        }
        if (firedThisPass) {
          return true
        }
        const ready = this.due(row, passNow)
        if (ready) {
          firedThisPass = true
        }
        return ready
      },
      accepted: () => this.noteAccepted(mailboxHandle),
      rejected: (rows: readonly StructuredMailSendRow[]) =>
        this.keepOnlyRejected(mailboxHandle, rows, passNow)
    }
  }

  forget(mailboxHandle: string): void {
    this.states.delete(mailboxHandle)
    this.clearTimer(mailboxHandle)
  }

  forgetSession(sessionId: string): void {
    for (const [mailboxHandle, state] of this.states) {
      if (state.sessionId === sessionId) {
        this.forget(mailboxHandle)
      }
    }
  }

  private stateFor(mailboxHandle: string, sessionId: string): MailboxRetryState {
    const existing = this.states.get(mailboxHandle)
    if (existing && existing.sessionId === sessionId) {
      return existing
    }
    this.clearTimer(mailboxHandle)
    const fresh: MailboxRetryState = { sessionId, attempts: 0, deadline: null, mode: null }
    this.states.set(mailboxHandle, fresh)
    return fresh
  }

  private clearTimer(mailboxHandle: string): void {
    const timer = this.timers.get(mailboxHandle)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(mailboxHandle)
    }
  }

  private armTimer(mailboxHandle: string, deadline: number, now = Date.now()): void {
    this.clearTimer(mailboxHandle)
    const timer = setTimeout(
      () => {
        this.timers.delete(mailboxHandle)
        this.recheck(mailboxHandle)
      },
      Math.max(0, deadline - now)
    )
    timer.unref?.()
    this.timers.set(mailboxHandle, timer)
  }
}
