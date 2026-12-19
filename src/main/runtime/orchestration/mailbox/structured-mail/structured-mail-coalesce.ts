import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { undeliveredInboxQuery } from '../../db/messages/undelivered-inbox-query'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000

type CoalesceFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
>

export function isFyi(message: CoalesceFields): boolean {
  return (
    message.type === 'status' &&
    message.priority === 'normal' &&
    !message.thread_id &&
    !message.reply_to &&
    !message.from_handle.startsWith('orca:')
  )
}

/** Whether this mail may wait a moment before it starts an idle chat: only agent FYIs to a
 *  coordinator or bot. Anything that needs action (questions, reports, blockers, answers, Orca's own
 *  notices, a coordinator's steering of its worker) starts the chat at once. */
export function coalescesBeforeIdleStart(
  mailboxHandle: string,
  batch: readonly CoalesceFields[]
): boolean {
  return !mailboxHandle.startsWith('dispatch:') && batch.every(isFyi)
}

/** A working chat holds this mailbox's later mail behind its one waiting card and folds it: a
 *  coordinator's or bot's inbox, never a coordinator's steering of its worker. */
export function foldsWhileWorking(mailboxHandle: string): boolean {
  return !mailboxHandle.startsWith('dispatch:')
}

/** Unread mail of this mailbox after `after` (a sequence): whether any of it needs action, and the
 *  newest sequence seen. The inbox index seeks to `after`, so a wait reads each arrival once. */
function scanUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  after: number
): { action: boolean; through: number } {
  const row = db.db
    .prepare(
      `SELECT MAX(sequence) AS through,
              MAX(NOT (type = 'status' AND priority = 'normal' AND thread_id IS NULL
                AND reply_to IS NULL AND from_handle NOT LIKE 'orca:%')) AS action
         FROM messages
        WHERE to_handle = ? AND read = 0 AND sequence > ? AND delivered_at IS NULL`
    )
    .get(mailboxHandle, after)
  return {
    action: Number(row?.action ?? 0) === 1,
    through: Math.max(after, Number(row?.through ?? after))
  }
}

/** Per mailbox: FYI-only mail waiting for the rest of its burst, and the timer that ends the wait. */
export class StructuredMailBurstWait {
  /** `fired`: the window is over, so the next pass sends whatever is waiting. `through`: the newest
   *  unread sequence already known to need no action. */
  private readonly waiting = new Map<
    string,
    { fired: boolean; through: number; cancel: () => void }
  >()

  constructor(
    private readonly deps: {
      /** A send would start a turn now; false when unreadable. */
      idle: (sessionId: string) => Promise<boolean>
      redrive: (mailboxHandle: string) => void
      getDb?: MailDatabaseOwner
    }
  ) {}

  /** A wait still holds: checked before a pass reads the mailbox's mail, so an arrival inside the
   *  window costs a read of that arrival alone. Mail that needs action, or the chat working, ends it. */
  async holding(db: OrchestrationDb, mailboxHandle: string, sessionId: string): Promise<boolean> {
    const waiting = this.waiting.get(mailboxHandle)
    if (!waiting || waiting.fired) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, waiting.through)
    if (scan.action) {
      return false
    }
    waiting.through = scan.through
    return (
      (await this.deps.idle(sessionId).catch(() => false)) === true &&
      this.waiting.get(mailboxHandle) === waiting
    )
  }

  /** FYI-only mail to an idle chat waits a moment for the rest of its burst. Mail that needs action
   *  never waits, and takes the waiting mail with it. A wait `holding` let go ends here. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly CoalesceFields[],
    /** The chat's state as the pass just read it, if it did. */
    idle?: boolean
  ): Promise<boolean> {
    if (this.waiting.has(mailboxHandle) || !coalescesBeforeIdleStart(mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return false
    }
    // The chat first: a working chat never waits, so it never pays for the scan.
    if ((idle ?? (await this.deps.idle(sessionId).catch(() => false))) !== true) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, 0)
    if (scan.action) {
      return false
    }
    const cancel = scheduleMailRecheck(
      STRUCTURED_MAIL_COALESCE_MS,
      () => {
        entry.fired = true
        this.deps.redrive(mailboxHandle)
      },
      () => this.end(mailboxHandle),
      this.deps.getDb ?? (() => db)
    )
    if (!cancel) {
      return false
    }
    const entry = { fired: false, through: scan.through, cancel }
    this.waiting.set(mailboxHandle, entry)
    return true
  }

  end(mailboxHandle: string): void {
    const waiting = this.waiting.get(mailboxHandle)
    if (waiting) {
      waiting.cancel()
      this.waiting.delete(mailboxHandle)
    }
  }
}

/** True only when Orca explicitly wrote reserved `passive: true` into the message's JSON payload. */
export function isPassive(message: Pick<MessageRow, 'payload'>): boolean {
  if (!message.payload) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(message.payload)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      'passive' in parsed &&
      parsed.passive === true
    )
  } catch {
    return false
  }
}

/** Whether a non-dispatch batch consists solely of explicitly marked passive mail. */
export function isPassiveBatch(
  mailboxHandle: string,
  batch: readonly Pick<MessageRow, 'payload'>[]
): boolean {
  return !mailboxHandle.startsWith('dispatch:') && batch.length > 0 && batch.every(isPassive)
}

/** Whether this mailbox has any deliverable unread waking mail, filtered in SQL with `LIMIT 1`
 *  using the same eligibility rules as selection. */
export function hasWakingUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  excludeTypes: readonly string[] = []
): boolean {
  const held = db.getOutstandingMailboxDelivery?.(mailboxHandle)?.messageIds
  const query = undeliveredInboxQuery(mailboxHandle, undefined, {
    ...(held?.length ? { excludeIds: held } : {}),
    ...(excludeTypes.length ? { excludeTypes } : {}),
    excludePassive: true,
    limit: 1
  })
  return Boolean(db.db.prepare(`SELECT 1 ${query.sql}`).get(...query.params))
}

/** Per mailbox: passive-only mail parked until waking mail arrives or the chat starts a turn that
 *  can take it mid-turn. */
export class StructuredMailPassiveWait {
  private readonly waiting = new Map<string, string>()

  constructor(
    private readonly deps: {
      /** A queued card can join a genuinely running steerable turn now; false when idle, held,
       *  queue-only, or unreadable. */
      canJoinTurn: (sessionId: string) => Promise<boolean>
    }
  ) {}

  /** A park still holds: checked before a pass reads the mailbox's mail via a `LIMIT 1` SQL check
   *  for waking mail. Waking mail, an owner change, or a joinable turn ends the park. */
  async holding(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    excludeTypes: readonly string[] = []
  ): Promise<boolean> {
    if (this.waiting.get(mailboxHandle) !== sessionId) {
      return false
    }
    if (hasWakingUnread(db, mailboxHandle, excludeTypes)) {
      this.waiting.delete(mailboxHandle)
      return false
    }
    if (await this.deps.canJoinTurn(sessionId).catch(() => false)) {
      this.waiting.delete(mailboxHandle)
      return false
    }
    return this.waiting.get(mailboxHandle) === sessionId
  }

  /** Passive-only mail parks unless a steerable turn can join; waking mail takes parked mail with it. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly Pick<MessageRow, 'payload'>[],
    excludeTypes: readonly string[] = []
  ): Promise<'park' | 'join' | 'send'> {
    if (!isPassiveBatch(mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return 'send'
    }
    if (await this.deps.canJoinTurn(sessionId).catch(() => false)) {
      this.end(mailboxHandle)
      return 'join'
    }
    if (hasWakingUnread(db, mailboxHandle, excludeTypes)) {
      this.end(mailboxHandle)
      return 'send'
    }
    this.waiting.set(mailboxHandle, sessionId)
    return 'park'
  }

  /** Message types excluded from selection by live typed waiters or an arrival's reserved set. */
  static excludedTypes(
    deps: {
      getMessageWaiters: (
        handle: string
      ) => ReadonlySet<{ typeFilter: readonly string[] | undefined }> | undefined
    },
    { mailboxHandle, reservedTypes }: { mailboxHandle: string; reservedTypes?: ReadonlySet<string> }
  ): string[] {
    const types = new Set(reservedTypes)
    deps
      .getMessageWaiters(mailboxHandle)
      ?.forEach((w) => w.typeFilter?.forEach((t) => types.add(t)))
    return [...types]
  }

  end(mailboxHandle: string): void {
    this.waiting.delete(mailboxHandle)
  }

  forgetSession(sessionId: string): void {
    for (const [mailboxHandle, owner] of this.waiting) {
      if (owner === sessionId) {
        this.waiting.delete(mailboxHandle)
      }
    }
  }
}

/** Coordinates passive-only parking ahead of the 2s unmarked-FYI burst wait. */
export class StructuredMailDeliveryWaits {
  private readonly passive: StructuredMailPassiveWait
  private readonly burst: StructuredMailBurstWait

  constructor(deps: {
    getDb?: MailDatabaseOwner
    idle: (sessionId: string) => Promise<boolean>
    canJoinTurn: (sessionId: string) => Promise<boolean>
    redrive: (mailboxHandle: string) => void
  }) {
    this.passive = new StructuredMailPassiveWait({ canJoinTurn: deps.canJoinTurn })
    this.burst = new StructuredMailBurstWait(deps)
  }

  async holding(
    db: OrchestrationDb,
    mailbox: string,
    sid: string,
    exclude: readonly string[] = []
  ) {
    return (
      (await this.passive.holding(db, mailbox, sid, exclude)) ||
      (await this.burst.holding(db, mailbox, sid))
    )
  }

  async waits(
    db: OrchestrationDb,
    mailbox: string,
    sid: string,
    batch: readonly (CoalesceFields & Pick<MessageRow, 'payload'>)[],
    idle: boolean | undefined,
    exclude: readonly string[] = []
  ): Promise<'park' | 'join' | 'send'> {
    const mode = await this.passive.waits(db, mailbox, sid, batch, exclude)
    if (mode !== 'send') {
      if (mode === 'park') {
        this.burst.end(mailbox)
      }
      return mode
    }
    return (await this.burst.waits(db, mailbox, sid, batch, idle)) ? 'park' : 'send'
  }

  end(mailbox: string): void {
    this.passive.end(mailbox)
    this.burst.end(mailbox)
  }

  forgetSession(sid: string): void {
    this.passive.forgetSession(sid)
  }

  static forPointerHost(
    deps: {
      getDb: MailDatabaseOwner
      host: {
        idle?: (sid: string) => Promise<boolean>
        canJoinTurn?: (sid: string) => Promise<boolean>
      }
    },
    redrive: (mailbox: string) => void
  ): StructuredMailDeliveryWaits {
    return new StructuredMailDeliveryWaits({
      getDb: deps.getDb,
      idle: (id) => deps.host.idle?.(id) ?? Promise.resolve(false),
      canJoinTurn: async (id) =>
        deps.host.canJoinTurn?.(id) ?? (deps.host.idle ? !(await deps.host.idle(id)) : true),
      redrive
    })
  }
}
