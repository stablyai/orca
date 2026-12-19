import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  hasWakingUnread,
  latestPassiveCursor,
  passiveExclusionKey,
  scanPassiveUnread
} from '../../db/messages/undelivered-inbox-query'

export { hasWakingUnread }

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

type PassiveFields = Pick<MessageRow, 'type' | 'priority' | 'from_handle' | 'payload'>

/** True only for Orca-authored normal status mail with pre-upgrade-safe `passive: true` provenance. */
export function isPassive({ type, priority, from_handle, payload }: PassiveFields): boolean {
  if (type !== 'status' || priority !== 'normal' || !payload) {
    return false
  }
  try {
    const p: unknown = JSON.parse(payload)
    const ok = !!p && typeof p === 'object' && !Array.isArray(p) && 'passive' in p
    if (!ok || p.passive !== true) {
      return false
    }
    const br = 'botRequest' in p ? p.botRequest : null
    return from_handle === 'orca:items' || (!!br && typeof br === 'object' && !Array.isArray(br))
  } catch {
    return false
  }
}

/** Whether a non-dispatch batch consists solely of explicitly marked passive mail. */
export const isPassiveBatch = (mailbox: string, batch: readonly PassiveFields[]) =>
  !mailbox.startsWith('dispatch:') && batch.length > 0 && batch.every(isPassive)

type WaiterLookup = (
  h: string
) => ReadonlySet<{ typeFilter: readonly string[] | undefined }> | undefined
type WaitTarget = {
  db: OrchestrationDb
  mailboxHandle: string
  sessionId: string
  reservedTypes?: ReadonlySet<string>
}
type PassiveAdmit = { idleNow?: boolean; passiveOnly: boolean; reservedTypes?: ReadonlySet<string> }

type Waiters = ReadonlySet<{ typeFilter: readonly string[] | undefined }>
type ExtWake = { db: OrchestrationDb | null; m: string; w?: Waiters; r?: ReadonlySet<string> }

export function excludedMailTypes(waiters?: Waiters, reserved?: ReadonlySet<string>): string[] {
  const types = new Set(reserved)
  waiters?.forEach((w) => w.typeFilter?.forEach((t) => types.add(t)))
  return [...types]
}

export function cardStillOwed(
  owed: readonly ('owed' | 'stale' | 'unavailable')[],
  released: boolean,
  ext: ExtWake | null
) {
  const s: 'owed' | 'stale' | 'unavailable' = owed.includes('stale')
    ? 'stale'
    : owed.includes('unavailable')
      ? 'unavailable'
      : 'owed'
  if (s !== 'owed' || released) {
    return { owed: s, wakeGone: false, ok: false }
  }
  const wakeGone =
    !!ext && (!ext.db || !hasWakingUnread(ext.db, ext.m, excludedMailTypes(ext.w, ext.r)))
  return { owed: s, wakeGone, ok: !wakeGone }
}

/** Per mailbox: passive-only mail parked until waking mail arrives or a steerable turn can join,
 *  coordinated ahead of `StructuredMailBurstWait`. Tracks `through` for O(1) incremental scans. */
export class StructuredMailPassiveWait {
  private readonly waiting = new Map<
    string,
    { sessionId: string; through: number; excludeKey: string }
  >()
  constructor(
    private readonly canJoinTurn: (sessionId: string) => Promise<boolean>,
    private readonly burst?: StructuredMailBurstWait,
    private readonly getMessageWaiters?: WaiterLookup,
    private readonly readIdle?: (sessionId: string) => Promise<boolean>,
    private readonly stillOwned?: (mailboxHandle: string, sessionId: string) => boolean
  ) {}

  private excluded = (m: string, r?: ReadonlySet<string>) =>
    excludedMailTypes(this.getMessageWaiters?.(m), r)

  async holding({ db, mailboxHandle: m, sessionId: s, reservedTypes: r }: WaitTarget) {
    const entry = this.waiting.get(m)
    if (entry?.sessionId === s) {
      const excluded = this.excluded(m, r)
      const excludeKey = passiveExclusionKey(db, m, excluded)
      const after = entry.excludeKey === excludeKey ? entry.through : 0
      const scan = scanPassiveUnread(db, m, after, excluded)
      if (!scan.waking) {
        entry.excludeKey = excludeKey
        entry.through = scan.through
        if (!(await this.canJoinTurn(s).catch(() => false)) && this.waiting.get(m) === entry) {
          return true
        }
      }
      this.waiting.delete(m)
    }
    return this.burst?.holding(db, m, s) ?? false
  }

  /** Resolves passive/burst wait for `initial`, re-selecting once if waking mail lands during the check. */
  async resolve<T extends CoalesceFields & Pick<MessageRow, 'id' | 'payload'>>(
    { db, mailboxHandle: m, sessionId: s, reservedTypes: r }: WaitTarget,
    initial: T[],
    knownIdle: boolean | undefined,
    reselect: () => T[]
  ): Promise<'park' | 'retry' | { batch: T[]; admit: PassiveAdmit }> {
    const idleFor = (size: number, known?: boolean) =>
      known ?? (size > 1 && foldsWhileWorking(m) ? this.readIdle?.(s) : undefined)
    let [batch, idleNow] = [initial, await idleFor(initial.length, knownIdle)]
    for (let reselected = false; ; reselected = true) {
      if (isPassiveBatch(m, batch)) {
        if (await this.canJoinTurn(s).catch(() => false)) {
          this.waiting.delete(m)
          return { batch, admit: { idleNow, passiveOnly: true } }
        }
        const excluded = this.excluded(m, r)
        // Synchronous after the await: no row can land between the waking check and reading the cursor.
        if (!hasWakingUnread(db, m, excluded)) {
          this.burst?.end(m)
          this.waiting.set(m, {
            sessionId: s,
            through: latestPassiveCursor(db, m),
            excludeKey: passiveExclusionKey(db, m, excluded)
          })
          return 'park'
        }
        if (!reselected) {
          this.waiting.delete(m)
          if (this.stillOwned && !this.stillOwned(m, s)) {
            return 'retry'
          }
          const next = reselect()
          if (next.length === 0) {
            return 'retry'
          }
          const same = next.length === batch.length && next.every((x, i) => x.id === batch[i]!.id)
          batch = next
          if (!same) {
            idleNow = await idleFor(batch.length)
          }
          continue
        }
      }
      this.waiting.delete(m)
      return (await this.burst?.waits(db, m, s, batch, idleNow))
        ? 'park'
        : { batch, admit: { idleNow, passiveOnly: false, reservedTypes: r } }
    }
  }

  /** Reset watermark to 0 when an older-sequence row may become deliverable again. */
  resetCursor(m: string): void {
    const e = this.waiting.get(m)
    if (e) {
      this.waiting.set(m, { sessionId: e.sessionId, through: 0, excludeKey: e.excludeKey })
    }
  }
  end(m: string): void {
    this.waiting.delete(m)
    this.burst?.end(m)
  }
  forgetSession = (sid: string): void =>
    this.waiting.forEach((e, m) => (e.sessionId === sid ? this.waiting.delete(m) : undefined))
}

export function deliveryWaits(
  getDeps: () => {
    getDb: MailDatabaseOwner
    getMessageWaiters?: WaiterLookup
    resolveStructuredTarget?: (m: string) => { sessionId: string } | null
    host: {
      idle?: (id: string) => Promise<boolean>
      canJoinTurn?: (id: string) => Promise<boolean>
    }
  },
  redrive: (m: string) => void
): StructuredMailPassiveWait {
  const h = () => getDeps().host
  const idle = async (id: string) => (await h().idle?.(id)) === true
  return new StructuredMailPassiveWait(
    async (id) => h().canJoinTurn?.(id) ?? (h().idle ? !(await idle(id)) : true),
    new StructuredMailBurstWait({ getDb: () => getDeps().getDb(), idle, redrive }),
    (m) => getDeps().getMessageWaiters?.(m),
    idle,
    (m, s) => getDeps().resolveStructuredTarget?.(m)?.sessionId === s
  )
}
