import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

export type PassiveMailFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
>

/** Whether this mail asks nothing of a chat on its own: it belongs in context at the next turn,
 *  never a reason to start one. */
export function isPassive(_db: OrchestrationDb, message: PassiveMailFields): boolean {
  return (
    message.type === 'status' &&
    message.priority === 'normal' &&
    !message.thread_id &&
    !message.reply_to &&
    !message.from_handle.startsWith('orca:')
  )
}

/** Whether this batch asks nothing of a chat on its own: passive mail to a coordinator or bot
 *  chat, never a coordinator's steering of its worker. */
export function isPassiveBatch(
  db: OrchestrationDb,
  mailboxHandle: string,
  batch: readonly PassiveMailFields[]
): boolean {
  return !mailboxHandle.startsWith('dispatch:') && batch.every((message) => isPassive(db, message))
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: columns match PassiveMailFields plus sequence from messages.
  const rows = db.db
    .prepare(
      `SELECT sequence, type, priority, thread_id, reply_to, from_handle
         FROM messages
        WHERE to_handle = ? AND read = 0 AND sequence > ? AND delivered_at IS NULL
        ORDER BY sequence ASC`
    )
    .all(mailboxHandle, after) as (PassiveMailFields & { sequence: number })[]
  let through = after
  for (const row of rows) {
    if (row.sequence > through) {
      through = row.sequence
    }
    if (!isPassive(db, row)) {
      return { action: true, through }
    }
  }
  return { action: false, through }
}

/** Per mailbox: passive-only mail parked until waking mail arrives or the chat starts a turn that
 *  can take it mid-turn. */
export class StructuredMailPassiveWait {
  /** `through`: the newest unread sequence already known to be passive. */
  private readonly waiting = new Map<string, { through: number }>()

  constructor(
    private readonly deps: {
      /** A send would start a turn now; false when unreadable or working. */
      idle: (sessionId: string) => Promise<boolean>
      /** Whether a queued card joins the chat's running turn rather than starting a turn at turn end. */
      joinsTurn: (sessionId: string) => boolean
    }
  ) {}

  /** A park still holds: checked before a pass reads the mailbox's mail, so a passive arrival
   *  costs a read of that arrival alone. Waking mail, or a turn that can take it mid-turn, ends it. */
  async holding(db: OrchestrationDb, mailboxHandle: string, sessionId: string): Promise<boolean> {
    const waiting = this.waiting.get(mailboxHandle)
    if (!waiting) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, waiting.through)
    if (scan.action) {
      this.waiting.delete(mailboxHandle)
      return false
    }
    waiting.through = scan.through
    if (!this.deps.joinsTurn(sessionId)) {
      return true
    }
    return (
      (await this.deps.idle(sessionId).catch(() => false)) === true &&
      this.waiting.get(mailboxHandle) === waiting
    )
  }

  /** Passive-only mail parks when the chat is idle, or when a working chat cannot take mail
   *  mid-turn. Waking mail never parks, and takes any parked passive mail with it. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly PassiveMailFields[],
    /** The chat's state as the pass just read it, if it did. */
    idle?: boolean
  ): Promise<boolean> {
    if (!isPassiveBatch(db, mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return false
    }
    if (
      this.deps.joinsTurn(sessionId) &&
      (idle ?? (await this.deps.idle(sessionId).catch(() => false))) !== true
    ) {
      this.end(mailboxHandle)
      return false
    }
    const scan = scanUnread(db, mailboxHandle, 0)
    if (scan.action) {
      this.end(mailboxHandle)
      return false
    }
    this.waiting.set(mailboxHandle, { through: scan.through })
    return true
  }

  end(mailboxHandle: string): void {
    this.waiting.delete(mailboxHandle)
  }
}
