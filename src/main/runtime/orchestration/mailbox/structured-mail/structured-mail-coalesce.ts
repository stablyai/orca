import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { undeliveredInboxQuery } from '../../db/messages/undelivered-inbox-query'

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

/** Deliverable unread mail of this mailbox after `after` (a sequence): whether any of it needs
 *  action, and the newest sequence seen. The inbox index seeks to `after`, so a wait reads each
 *  arrival once using the same eligibility rules as selection. */
function scanUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  after: number,
  excludeTypes: readonly string[] = []
): { action: boolean; through: number } {
  const held = db.getOutstandingMailboxDelivery?.(mailboxHandle)?.messageIds
  const query = undeliveredInboxQuery(mailboxHandle, undefined, {
    ...(held?.length ? { excludeIds: held } : {}),
    ...(excludeTypes.length ? { excludeTypes } : {}),
    ...(after > 0 ? { afterSequence: after } : {})
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: columns match PassiveMailFields plus sequence from messages.
  const rows = db.db
    .prepare(`SELECT sequence, type, priority, thread_id, reply_to, from_handle ${query.sql}`)
    .all(...query.params) as (PassiveMailFields & { sequence: number })[]
  let through = after
  for (const row of rows) {
    if (!excludeTypes.length && row.sequence > through) {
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
      /** A queued card can join a genuinely running steerable turn now; false when idle, held,
       *  queue-only, or unreadable. */
      canJoinTurn: (sessionId: string) => Promise<boolean>
    }
  ) {}

  /** A park still holds: checked before a pass reads the mailbox's mail, so a passive arrival
   *  costs a read of that arrival alone. Waking mail, or a turn that can take it mid-turn, ends it. */
  async holding(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    excludeTypes: readonly string[] = []
  ): Promise<boolean> {
    const waiting = this.waiting.get(mailboxHandle)
    if (!waiting) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, waiting.through, excludeTypes)
    if (scan.action) {
      this.waiting.delete(mailboxHandle)
      return false
    }
    waiting.through = scan.through
    if (await this.deps.canJoinTurn(sessionId).catch(() => false)) {
      this.waiting.delete(mailboxHandle)
      return false
    }
    return this.waiting.get(mailboxHandle) === waiting
  }

  /** Passive-only mail parks unless the chat has a genuinely running turn that can take mail
   *  mid-turn (`join`). Waking mail never parks (`send`), and takes any parked passive mail with it. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly PassiveMailFields[],
    excludeTypes: readonly string[] = []
  ): Promise<'park' | 'join' | 'send'> {
    if (!isPassiveBatch(db, mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return 'send'
    }
    if (await this.deps.canJoinTurn(sessionId).catch(() => false)) {
      this.end(mailboxHandle)
      return 'join'
    }
    const scan = scanUnread(db, mailboxHandle, 0, excludeTypes)
    if (scan.action) {
      this.end(mailboxHandle)
      return 'send'
    }
    this.waiting.set(mailboxHandle, { through: scan.through })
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
}
