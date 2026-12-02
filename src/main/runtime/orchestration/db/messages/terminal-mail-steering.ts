import type Database from '../../../../sqlite/sync-database'

type SteeringRow = {
  sequence?: unknown
  terminal_idle_mailbox?: unknown
  id?: unknown
}

type SteeringReads = {
  version: unknown
  prefixes: Map<string, Map<string, number>>
}

const MAX_MAILBOX_PREFIXES = 4096
const MAX_QUERY_PREFIXES = 8
const readsByDb = new WeakMap<Database.Database, SteeringReads>()

export function installTerminalMailSteering(db: Database.Database): void {
  db.function('invalidate_terminal_mail_steering', (mailbox, sequence) => {
    if (typeof mailbox === 'string' && typeof sequence === 'number') {
      invalidatePrefix(db, mailbox, sequence)
    }
    return null
  })
  db.exec(`
    CREATE TEMP TRIGGER orchestration_terminal_mail_steering_update
    AFTER UPDATE ON main.messages
    WHEN NEW.read = 0 AND NEW.delivery_contract = 'current_delivery'
      AND (NEW.terminal_idle_mailbox IS NULL OR NEW.terminal_idle_mailbox <> NEW.to_handle)
      AND (OLD.to_handle <> NEW.to_handle OR OLD.read <> 0
        OR OLD.delivery_contract <> NEW.delivery_contract OR OLD.type <> NEW.type
        OR (NEW.delivered_at IS NULL AND NEW.pointer_enter_pending = 0
          AND (OLD.delivered_at IS NOT NULL OR OLD.pointer_enter_pending <> 0))
        OR OLD.terminal_idle_mailbox = OLD.to_handle)
    BEGIN SELECT invalidate_terminal_mail_steering(NEW.to_handle, NEW.sequence); END;
  `)
}

export function terminalMailNeedsIdle(row: SteeringRow, mailbox: string): boolean {
  return row.terminal_idle_mailbox === mailbox
}

export function noteTerminalMailInsert(
  db: Database.Database,
  message: { to_handle: string; sequence: number; terminal_idle_mailbox?: string | null }
): void {
  // A rolled-back write can reuse a sequence. Normal appends are always beyond the prefix.
  if (!terminalMailNeedsIdle(message, message.to_handle)) {
    invalidatePrefix(db, message.to_handle, message.sequence)
  }
}

function invalidatePrefix(db: Database.Database, mailbox: string, sequence: number): void {
  const mailboxes = readsByDb.get(db)?.prefixes
  const prefixes = mailboxes?.get(mailbox)
  if (!prefixes) {
    return
  }
  for (const [key, prefix] of prefixes) {
    if (sequence <= prefix) {
      prefixes.delete(key)
    }
  }
  if (prefixes.size === 0) {
    mailboxes?.delete(mailbox)
  }
}

/** Only remember an inspected prefix of idle-only rows. Each retry seeks beyond that prefix. */
export function readSteerableTerminalMail<Row extends SteeringRow>(
  db: Database.Database,
  mailbox: string,
  query: () => string,
  read: (afterSequence: number) => Row[],
  after = 0
): Row[] {
  let state = readsByDb.get(db)
  let prefixes = state?.prefixes.get(mailbox)
  if (prefixes) {
    const version = db.pragma('data_version', { simple: true })
    if (version !== state?.version) {
      state = { version, prefixes: new Map() }
      readsByDb.set(db, state)
      prefixes = undefined
    }
  }
  const key = prefixes ? query() : undefined
  let afterSequence = Math.max(after, (key && prefixes?.get(key)) || 0)
  for (;;) {
    const rows = read(afterSequence)
    const firstHeld = rows.findIndex((row) => terminalMailNeedsIdle(row, mailbox))
    if (firstHeld < 0) {
      return rows
    }
    const firstEligible = rows.findIndex((row) => !terminalMailNeedsIdle(row, mailbox))
    const lastHeld = rows[(firstEligible < 0 ? rows.length : firstEligible) - 1]?.sequence
    if (typeof lastHeld === 'number' && lastHeld > afterSequence) {
      if (!state) {
        state = { version: db.pragma('data_version', { simple: true }), prefixes: new Map() }
        readsByDb.set(db, state)
      }
      if (!prefixes) {
        if (state.prefixes.size >= MAX_MAILBOX_PREFIXES) {
          const oldest = state.prefixes.keys().next().value
          if (oldest !== undefined) {
            state.prefixes.delete(oldest)
          }
        }
        prefixes = new Map()
        state.prefixes.set(mailbox, prefixes)
      }
      const prefixKey = key ?? query()
      if (!prefixes.has(prefixKey) && prefixes.size >= MAX_QUERY_PREFIXES) {
        prefixes.clear()
      }
      prefixes.set(prefixKey, lastHeld)
      afterSequence = lastHeld
    } else if (firstEligible < 0) {
      return []
    }
    if (firstEligible >= 0) {
      return rows.filter((row) => !terminalMailNeedsIdle(row, mailbox))
    }
  }
}

export function terminalMailWaitingForIdle(
  db: Database.Database,
  mailbox: string,
  limit: number
): number[] {
  return db
    .prepare(`
      SELECT sequence, terminal_idle_mailbox FROM messages INDEXED BY idx_messages_undelivered_inbox
      WHERE to_handle = ? AND read = 0 AND delivered_at IS NULL AND pointer_enter_pending = 0
        AND delivery_contract = 'current_delivery'
      ORDER BY sequence LIMIT ?
    `)
    .all(mailbox, limit)
    .flatMap((row) =>
      terminalMailNeedsIdle(row, mailbox) && typeof row.sequence === 'number' ? [row.sequence] : []
    )
}

/** An idle delivery arms only the rows in the ordinary next batch. */
export function allowTerminalMailAfterIdle(
  db: Database.Database,
  mailbox: string,
  limit: number
): boolean {
  const held = terminalMailWaitingForIdle(db, mailbox, limit)
  if (held.length === 0) {
    return false
  }
  const result = db
    .prepare(`
    UPDATE messages SET terminal_idle_mailbox = NULL
    WHERE terminal_idle_mailbox = ? AND sequence IN (${held.map(() => '?').join(',')})
  `)
    .run(mailbox, ...held)
  return Number(result.changes) > 0
}
