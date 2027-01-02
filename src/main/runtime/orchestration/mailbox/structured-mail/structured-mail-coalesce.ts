import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { BOT_WISH_MAIL_PREFIX, isBotWishMail } from '#shared/bots/wishes/bot-wish-mail-id'
import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000

type CoalesceFields = Pick<
  MessageRow,
  'id' | 'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle' | 'payload'
>

function isRoutineItemSystemMail(
  message: Pick<CoalesceFields, 'id' | 'from_handle' | 'payload'>
): boolean {
  if (
    message.from_handle !== BOT_ITEM_MAIL_SENDER ||
    isBotWishMail(message.id) ||
    !message.payload
  ) {
    return false
  }
  if (!message.payload.includes('"routineSystemWake"')) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(message.payload)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'routineSystemWake' in parsed &&
      parsed.routineSystemWake === true
    )
  } catch {
    return false
  }
}

export function isFyi(message: CoalesceFields): boolean {
  return (
    message.type === 'status' &&
    message.priority === 'normal' &&
    !message.thread_id &&
    !message.reply_to &&
    (!message.from_handle.startsWith('orca:') || isRoutineItemSystemMail(message))
  )
}

/** Whether this mail may wait a moment before it starts an idle chat: agent FYIs or routine Orca
 *  item check-backs to a coordinator or bot. Anything that needs immediate action (owner messages,
 *  questions, reports, blockers, answers, reassignments, escalations, worker steering) starts at once. */
function coalescesBeforeIdleStart(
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
                AND reply_to IS NULL AND (
                  from_handle NOT LIKE 'orca:%'
                  OR (from_handle = '${BOT_ITEM_MAIL_SENDER}'
                      AND NOT (id GLOB '${BOT_WISH_MAIL_PREFIX}*')
                      AND CASE WHEN json_valid(payload) = 1
                               THEN COALESCE(json_type(payload, '$.routineSystemWake') = 'true', 0)
                               ELSE 0 END)
                ))) AS action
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
