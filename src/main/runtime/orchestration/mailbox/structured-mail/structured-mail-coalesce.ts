import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { undeliveredInboxQuery } from '../../db/messages/undelivered-inbox-query'

export type PassiveMailFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
> & { payload?: string | null }

function isPassiveBotAnswerPayload(payload: string | null | undefined, replyTo: string): boolean {
  if (!payload) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      'passive' in parsed &&
      parsed.passive === true &&
      'requestId' in parsed &&
      parsed.requestId === replyTo &&
      'botAnswer' in parsed &&
      typeof parsed.botAnswer === 'object' &&
      parsed.botAnswer !== null &&
      !Array.isArray(parsed.botAnswer)
    )
  } catch {
    return false
  }
}

/** Whether this mail asks nothing of a chat on its own: it belongs in context at the next turn,
 *  never a reason to start one. Kept in lockstep with `PASSIVE_MAIL_SQL`. */
export function isPassive(db: OrchestrationDb, message: PassiveMailFields): boolean {
  if (
    message.type !== 'status' ||
    message.priority !== 'normal' ||
    message.from_handle.startsWith('orca:')
  ) {
    return false
  }
  if (!message.thread_id && !message.reply_to) {
    return true
  }
  const replyTo = message.reply_to
  if (!replyTo) {
    return false
  }
  return (
    isPassiveBotAnswerPayload(message.payload, replyTo) &&
    db.getBotRequest(replyTo)?.purpose === 'handoff'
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

/** Whether this mailbox has any deliverable unread waking mail, filtered in SQL with `LIMIT 1`
 *  using the same eligibility rules as selection. */
function hasWakingUnread(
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
  private readonly waiting = new Set<string>()

  constructor(
    private readonly deps: {
      /** A queued card can join a genuinely running steerable turn now; false when idle, held,
       *  queue-only, or unreadable. */
      canJoinTurn: (sessionId: string) => Promise<boolean>
    }
  ) {}

  /** A park still holds: checked before a pass reads the mailbox's mail via a `LIMIT 1` SQL check
   *  for waking mail. Waking mail, or a turn that can take it mid-turn, ends the park. */
  async holding(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    excludeTypes: readonly string[] = []
  ): Promise<boolean> {
    if (!this.waiting.has(mailboxHandle)) {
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
    return this.waiting.has(mailboxHandle)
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
    if (hasWakingUnread(db, mailboxHandle, excludeTypes)) {
      this.end(mailboxHandle)
      return 'send'
    }
    this.waiting.add(mailboxHandle)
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
