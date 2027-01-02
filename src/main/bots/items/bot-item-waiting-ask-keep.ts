// The ask waiting on each item's owner, kept beside the items so an open reads only the events since it.
// Writes never touch it, so it costs them nothing; a side table, not a migration step, so older builds keep
// writing the file, and their events are checked like any other.
import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import {
  botItemQuestionPairing,
  botItemWaitingAsk,
  type BotItemQuestionAnswers
} from '../../../shared/bots/items/bot-item-question-answers'
import { botItemQuestionLine, botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import {
  botItemEventId,
  parseBotItemEventId,
  type BotItemActor
} from '../../../shared/bots/items/bot-items'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import { eventRecordOf, eventViewOf, optionalInteger } from './bot-items-rows'

/** The pairing rules a kept ask was worked out by; bump it with any change to what
 *  `botItemQuestionPairing` pairs. Kept asks are also keyed by the build (its commit, or on the server,
 *  whose bundle names none, its version), so any other build's are worked out again. */
export const WAITING_ASK_RULES = 9

let keptBy: string | null = null

function keptByThisBuild(): string {
  keptBy ??= `${WAITING_ASK_RULES}:${
    typeof ORCA_BUILD_COMMIT === 'string' ? ORCA_BUILD_COMMIT : (process.env.ORCA_APP_VERSION ?? '')
  }`
  return keptBy
}

/** An ask (0: none) as pairing the item's events up to `at` found it. */
export type PairedWaitingAsk = { ask: number | null; at: number }

/** What one event can do to a kept ask, as pairing reads it: a question by anyone but the owner can make
 *  one wait; an owner comment, an answer's move or a move off Needs you can only answer or end one, so a
 *  kept "none" still holds after it; anything else (a bot comment that asks nothing, a move onto Needs you
 *  that answers nothing) pairs nothing. */
export function waitingAskChange(
  kind: string,
  actor: BotItemActor,
  data: Record<string, unknown>
): 'asks' | 'answers' | null {
  if (kind === 'commented') {
    if (actor.kind === 'owner') {
      return 'answers'
    }
    return botItemQuestionShape(data).decisions.length > 0 ? 'asks' : null
  }
  if (kind === 'status') {
    return data.to === 'needs_you' && data.cause !== 'answer' ? null : 'answers'
  }
  return null
}

/** Makes the table on a file this build may write; false when the disk refuses. */
export function ensureKeptWaitingAsks(db: SyncDatabase): boolean {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS item_waiting_asks (
      item_uid TEXT PRIMARY KEY,
      ask INTEGER NOT NULL,
      at INTEGER NOT NULL,
      rules TEXT NOT NULL
    ) WITHOUT ROWID`)
    return true
  } catch (error) {
    console.warn('[bots] items: waiting asks are not kept this run; opens read every event', error)
    return false
  }
}

export function hasKeptWaitingAsks(db: SyncDatabase): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_waiting_asks'")
      .get()
  )
}

/** The item's waiting ask from all its events (or through `upToId`), as clients pair them, while it is open. */
export function pairWaitingAsk(db: SyncDatabase, uid: string, upToId?: number): PairedWaitingAsk {
  const records = itemEventRecords(db, uid, upToId)
  // Any open status pairs alike; readers drop the ask once the item closes.
  const ask = botItemWaitingAsk({ status: 'working' }, records.map(eventViewOf))
  return { ask: ask ? parseBotItemEventId(ask.askId) : null, at: records.at(-1)?.id ?? 0 }
}

function itemEventRecords(db: SyncDatabase, uid: string, upToId?: number) {
  const rows =
    upToId === undefined
      ? db.prepare('SELECT * FROM item_events WHERE item_uid = ? ORDER BY id').all(uid)
      : db
          .prepare('SELECT * FROM item_events WHERE item_uid = ? AND id <= ? ORDER BY id')
          .all(uid, upToId)
  return rows.map(eventRecordOf)
}

const ASKED_TEXT_MAX = 2_500

/** What a question comment asks, for a reader that never saw it: its context, shortened to keep the
 *  question lines after it whole; a comment with no ask is all prose. */
export function askedTextOf(data: Record<string, unknown>): string {
  const { body, decisions } = botItemQuestionShape(data)
  const context = body.trim()
  const questions = decisions.map(({ question }) => question).join('\n')
  // Beside the questions go a blank line and the ellipsis of a shortened context.
  const contextRoom = ASKED_TEXT_MAX - questions.length - 3
  if (questions && context && context !== questions && contextRoom > 0) {
    return `${ellipsizeCodeUnits(context, contextRoom)}\n\n${questions}`
  }
  return ellipsizeCodeUnits(questions || context, ASKED_TEXT_MAX)
}

/** The ask's questions, by their first line, at the skipped indices still open once the owner's
 *  `answer` lands, as clients pair the item's events: a line any comment answered is never skipped. */
export function skippedQuestionsOf(
  db: SyncDatabase,
  uid: string,
  ask: number,
  skipped: readonly number[],
  answer: Record<string, unknown>
): string[] {
  const entry = askOnceAnswered(db, uid, ask, answer)
  return [...new Set(skipped)].flatMap((index) => {
    const decision = entry?.shape.decisions[index]
    return decision && entry.answers[index] === null ? [botItemQuestionLine(decision.question)] : []
  })
}

/** The waiting ask's questions still open; only an ask of several can be partly answered, so only it is paired. */
export function openQuestionsOf(db: SyncDatabase, uid: string, ask: number): string[] {
  const row = db.prepare('SELECT * FROM item_events WHERE id = ?').get(ask)
  const { decisions } = botItemQuestionShape(row ? eventRecordOf(row).data : {})
  const answers = decisions.length > 1 ? askOnceAnswered(db, uid, ask)?.answers : undefined
  return decisions.filter((_, index) => !answers?.[index]).map(({ question }) => question)
}

/** The ask as clients pair it now, or once the owner's `answer` lands. */
export function askOnceAnswered(
  db: SyncDatabase,
  uid: string,
  ask: number,
  answer?: Record<string, unknown>
): BotItemQuestionAnswers | undefined {
  // Events before the ask pair into its entry only through the lines earlier asks asked.
  const events = db
    .prepare(
      `SELECT * FROM item_events WHERE item_uid = ?
         AND (id >= ? OR (kind = 'commented' AND json_extract(data, '$.ask') IS NOT NULL))
       ORDER BY id`
    )
    .all(uid, ask)
    .map((row) => eventViewOf(eventRecordOf(row)))
  if (answer) {
    const next = (parseBotItemEventId(events.at(-1)?.id ?? '') ?? 0) + 1
    events.push({
      id: botItemEventId(next),
      kind: 'commented',
      actor: { kind: 'owner' },
      data: answer,
      at: 0
    })
  }
  return botItemQuestionPairing({ status: 'working' }, events).questions.get(botItemEventId(ask))
}

/** Keeps a pairing only while it read the item's newest event: one a write landed after stays unkept. */
function keepWaitingAsk(db: SyncDatabase, uid: string, paired: PairedWaitingAsk): void {
  db.prepare(
    `INSERT INTO item_waiting_asks (item_uid, ask, at, rules)
       SELECT ?, ?, ?, ? WHERE (SELECT last_event_id FROM items WHERE uid = ?) = ?
     ON CONFLICT(item_uid) DO UPDATE SET ask = excluded.ask, at = excluded.at, rules = excluded.rules`
  ).run(uid, paired.ask ?? 0, paired.at, keptByThisBuild(), uid, paired.at)
}

let keepFailureTold = false

/** Outside any write and never waiting on another writer; a keep that fails (busy, a full disk) leaves the
 *  last kept ask, and a later open checks or pairs again. */
function quietly(db: SyncDatabase, keep: () => void): void {
  const timeout = Number(db.pragma('busy_timeout', { simple: true }) ?? 0)
  db.pragma('busy_timeout = 0')
  try {
    keep()
  } catch (error) {
    // Another writer is routine. Anything else is told once per run: a file the disk won't let us write
    // fails every keep, and each open still reads right.
    if (!isTransientSqliteContention(error) && !keepFailureTold) {
      keepFailureTold = true
      console.warn('[bots] items: keeping a waiting ask failed', error)
    }
  } finally {
    db.pragma(`busy_timeout = ${timeout}`)
  }
}

/** Events after a kept ask that an open checks before pairing every event again. Past it the open pairs
 *  them all and keeps the result, so the next open's check is short again. */
const CHECKED_EVENTS = 64

/** The item's kept row under these rules; none when the table can't be read (a shape another build left),
 *  so the open pairs every event as main does. */
function keptRow(db: SyncDatabase, uid: string): SqliteRow | undefined {
  try {
    return db
      .prepare('SELECT ask, at FROM item_waiting_asks WHERE item_uid = ? AND rules = ?')
      .get(uid, keptByThisBuild())
  } catch {
    return undefined
  }
}

// Scope both maps to the reader handle so retiring a file also retires its pairings.
const readers = new WeakMap<
  SyncDatabase,
  {
    cache: Map<string, PairedWaitingAsk>
    pending: Map<string, PendingWaitingAsk>
  }
>()

export function registerWaitingAskReader(db: SyncDatabase): Map<string, PendingWaitingAsk> {
  const pending = new Map<string, PendingWaitingAsk>()
  readers.set(db, { cache: new Map(), pending })
  return pending
}

/** The kept ask while no event since it can change it, else paired from all the item's events and kept for
 *  the next open (immediately when `deferTo` is null, or queued onto `deferTo` for a post-commit keep). */
export function waitingAskOf(
  db: SyncDatabase,
  uid: string,
  keeps: boolean,
  deferTo: PendingWaitingAsk[] | null
): number | null {
  const reader = readers.get(db)
  const save = (paired: PairedWaitingAsk): void => {
    if (reader) {
      reader.cache.set(uid, paired)
      if (reader.cache.size > 512) {
        reader.cache.delete(reader.cache.keys().next().value!)
      }
      reader.pending.set(uid, { uid, paired })
      return
    }
    if (!keeps) {
      return
    }
    if (deferTo === null) {
      quietly(db, () => keepWaitingAsk(db, uid, paired))
    } else {
      deferTo.push({ uid, paired })
    }
  }
  const kept = keeps || reader ? keptRow(db, uid) : undefined
  const cached = reader?.cache.get(uid)
  const at = kept ? (optionalInteger(kept, 'at') ?? 0) : 0
  const newer = cached && cached.at > at ? cached : undefined
  if (kept || newer) {
    const ask = newer ? (newer.ask ?? 0) : (optionalInteger(kept!, 'ask') ?? 0)
    const since = db
      .prepare('SELECT * FROM item_events WHERE item_uid = ? AND id > ? ORDER BY id LIMIT ?')
      .all(uid, newer?.at ?? at, CHECKED_EVENTS + 1)
      .map(eventRecordOf)
    const changes = new Set(
      since.map((event) => waitingAskChange(event.kind, event.actor, event.data))
    )
    if (!changes.has('asks') && (ask === 0 || !changes.has('answers'))) {
      if (since.length <= CHECKED_EVENTS) {
        if (newer) {
          save({ ask: newer.ask, at: since.at(-1)?.id ?? newer.at })
        }
        return ask === 0 ? null : ask
      }
      const tip = since.at(-1)?.id ?? 0
      const row = db.prepare('SELECT last_event_id FROM items WHERE uid = ?').get(uid)
      if (tip > 0 && row !== undefined && tip === optionalInteger(row, 'last_event_id')) {
        const advanced: PairedWaitingAsk = { ask: ask === 0 ? null : ask, at: tip }
        save(advanced)
        return advanced.ask
      }
    }
  }
  const paired = pairWaitingAsk(db, uid)
  save(paired)
  return paired.ask
}

export type PendingWaitingAsk = { uid: string; paired: PairedWaitingAsk }

export function keepWaitingAsksQuietly(
  db: SyncDatabase,
  entries: readonly PendingWaitingAsk[]
): void {
  for (const { uid, paired } of entries) {
    quietly(db, () => keepWaitingAsk(db, uid, paired))
  }
}
