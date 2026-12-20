import type { StructuredMailPasses } from '../structured-pointer/structured-mail-passes'
import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { StructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import { restoredMailNeedsRunningAgent } from '../structured-pointer/restored-mail-admission'

/** Bounded exponential backoff for transient start/transport rejections (0 steady-idle wakeups once settled or capped). */
export const DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS: readonly number[] = [
  10_000, 30_000, 90_000, 270_000, 600_000
]

/** How long a running agent seen before its final hold is recorded may still release it. */
const READY_MARK_MS = 60_000

type MailboxRetryState = {
  sessionId: string
  /** Total retry backoffs scheduled for this mailbox since last acceptance/forget (shared across refused and rejected). */
  attempts: number
  deadline: number | null
  /** `rejected` and `final` hold the owner's mail: a retry budget still pending, or a start that cannot succeed. */
  mode: 'rejected' | 'refused' | 'final' | null
  /** The operations of the final failures that hold it. */
  finals?: readonly string[]
  /** Final failures a later running agent released: probed again like transient ones. */
  released?: Set<string>
}

/** Schedules bounded retries when a chat transiently fails to start or admit structured mail. */
export class StructuredMailStartRetry {
  private readonly states = new Map<string, MailboxRetryState>()
  private readonly timers = new Map<string, { cancel: () => void; arrival: boolean }>()
  /** Sessions whose agent came up with no final hold yet to release: the next one recorded is released once. */
  private readonly readySessions = new Map<string, number>()
  /** Mailboxes each session held as final, so a status edge visits only its own. */
  private readonly finalMailboxes = new Map<string, Set<string>>()
  private readonly delays: readonly number[]

  constructor(
    private readonly recheck: (mailboxHandle: string) => void,
    delaysMs: readonly number[] = DEFAULT_STRUCTURED_MAIL_START_RETRY_DELAYS_MS,
    private readonly host?: Pick<StructuredMailboxPointerHost, 'mailHeld' | 'agentReady'>,
    private readonly getDb?: MailDatabaseOwner,
    private readonly passes?: Pick<StructuredMailPasses, 'hasArrival' | 'noteArrival'>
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
    // A spent budget holds nothing: new mail goes, as a natural probe, and its acceptance recovers the rest.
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

  /** Schedule a bounded retry for a transient pre-admission refusal (e.g. unattached or refused while waking).
   *  A `final` refusal waits for the chat's next edge, not a timer. */
  scheduleRefused(
    mailboxHandle: string,
    sessionId: string,
    final = false,
    now = Date.now()
  ): boolean {
    if (final) {
      // An earlier transient refusal's timer would only replay it.
      if (this.states.get(mailboxHandle)?.mode === 'refused') {
        this.clearDeadline(mailboxHandle)
      }
      return false
    }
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

  /** A transient refusal can move a new message from a pass to a timer and back. */
  hasArrival(mailbox: string): boolean {
    return this.passes?.hasArrival(mailbox) === true || this.timers.get(mailbox)?.arrival === true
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

  /** Whether this owner's mail waits instead of sending: a final failure, or a transient budget pending. */
  held(mailboxHandle: string, sessionId: string): boolean {
    const state = this.states.get(mailboxHandle)
    return state?.sessionId === sessionId && (state.mode === 'rejected' || state.mode === 'final')
  }

  /** The owner's current final start failures, released ones aside: any holds its mail, timer off. */
  private noteFinal(
    mailboxHandle: string,
    owner: string | null,
    rows: readonly StructuredMailSendRow[]
  ): boolean {
    const state = this.states.get(mailboxHandle)
    const live = rows.filter(
      (row) =>
        row.session_id === owner &&
        !(state?.sessionId === owner && state.released?.has(row.operation_id))
    )
    if (live.length === 0) {
      if (state?.mode === 'final') {
        state.mode = null
        this.unindexFinal(mailboxHandle, state.sessionId)
      }
      return false
    }
    const held = this.stateFor(mailboxHandle, live[0]!.session_id)
    // A running agent seen before this hold was recorded (a race, or a relaunch) releases it once.
    // This pass still holds, so newer mail waits; the fresh settle probes the oldest released card first.
    if (owner && this.takeReady(owner)) {
      held.released = new Set([...(held.released ?? []), ...live.map((row) => row.operation_id)])
      this.recheck(mailboxHandle)
    }
    held.mode = 'final'
    const mailboxes = this.finalMailboxes.get(held.sessionId) ?? new Set<string>()
    this.finalMailboxes.set(held.sessionId, mailboxes.add(mailboxHandle))
    held.finals = live.map((row) => row.operation_id)
    held.deadline = null
    this.clearTimer(mailboxHandle)
    return true
  }

  /** A changed status: an agent running again releases its final holds, or the next one recorded; else that mark ends. */
  statusEdge(sessionId: string, changed: boolean): void {
    if (!changed) {
      return
    }
    if (!this.host?.agentReady?.(sessionId)) {
      this.readySessions.delete(sessionId)
      return
    }
    let released = false
    for (const mailboxHandle of this.finalMailboxes.get(sessionId) ?? []) {
      const state = this.states.get(mailboxHandle)
      if (state?.sessionId === sessionId && state.mode === 'final') {
        state.mode = null
        state.released = new Set([...(state.released ?? []), ...(state.finals ?? [])])
        released = true
      }
    }
    this.finalMailboxes.delete(sessionId)
    if (!released) {
      this.markReady(sessionId, Date.now())
    }
  }

  /** A ready mark lasts only the short race it covers, so marks of chats that never fail drop off. */
  private markReady(sessionId: string, now: number): void {
    this.readySessions.delete(sessionId)
    this.readySessions.set(sessionId, now + READY_MARK_MS)
    for (const [oldest, expires] of this.readySessions) {
      if (expires > now) {
        break
      }
      this.readySessions.delete(oldest)
    }
  }

  private unindexFinal(mailboxHandle: string, sessionId: string): void {
    const mailboxes = this.finalMailboxes.get(sessionId)
    mailboxes?.delete(mailboxHandle)
    if (mailboxes?.size === 0) {
      this.finalMailboxes.delete(sessionId)
    }
  }

  private takeReady(sessionId: string, now = Date.now()): boolean {
    const expires = this.readySessions.get(sessionId)
    this.readySessions.delete(sessionId)
    return expires !== undefined && expires > now
  }

  /** Settlement hooks bound to one mailbox pass; returns undefined for restored mailboxes that must not auto-start. */
  forMailbox(mailboxHandle: string, owner: string | null) {
    if (restoredMailNeedsRunningAgent(mailboxHandle)) {
      return undefined
    }
    const mailHeld = this.host?.mailHeld
    const passNow = Date.now()
    // One wave per mailbox per pass; the resend sends only its oldest card.
    let firedThisPass = false
    return {
      final: (rows: readonly StructuredMailSendRow[]) => this.noteFinal(mailboxHandle, owner, rows),
      released: (row: StructuredMailSendRow) =>
        this.states.get(mailboxHandle)?.released?.has(row.operation_id) === true,
      due: (row: StructuredMailSendRow) => {
        if (mailHeld?.(row.session_id, mailboxHandle)) {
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
    const state = this.states.get(mailboxHandle)
    if (state) {
      this.unindexFinal(mailboxHandle, state.sessionId)
    }
    this.states.delete(mailboxHandle)
    this.clearTimer(mailboxHandle)
  }

  forgetSession(sessionId: string): void {
    this.readySessions.delete(sessionId)
    this.finalMailboxes.delete(sessionId)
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
    if (existing) {
      this.unindexFinal(mailboxHandle, existing.sessionId)
    }
    const fresh: MailboxRetryState = { sessionId, attempts: 0, deadline: null, mode: null }
    this.states.set(mailboxHandle, fresh)
    return fresh
  }

  private clearTimer(mailboxHandle: string): void {
    this.timers.get(mailboxHandle)?.cancel()
    this.timers.delete(mailboxHandle)
  }

  private armTimer(mailboxHandle: string, deadline: number, now = Date.now()): void {
    const arrival = this.hasArrival(mailboxHandle)
    this.clearTimer(mailboxHandle)
    const cancel = scheduleMailRecheck(
      Math.max(0, deadline - now),
      () => {
        this.timers.delete(mailboxHandle)
        this.recheck(mailboxHandle)
        if (arrival) {
          this.passes?.noteArrival(mailboxHandle)
        }
      },
      () => this.forget(mailboxHandle),
      this.getDb
    )
    if (cancel) {
      this.timers.set(mailboxHandle, { cancel, arrival })
    } else {
      this.forget(mailboxHandle)
    }
  }
}

/** What a card's admission asks of the retry owner. */
export type StructuredMailRetryHooks = Pick<
  StructuredMailStartRetry,
  'scheduleRefused' | 'clearDeadline' | 'forget' | 'held'
>
