// Durable per-question state machine for delegated task questions routed back up a bot delegation
// chain before escalating once to Needs you. Stored in orchestration.db so bot-items.sqlite needs
// zero schema/write-floor changes.
import { createHash, randomUUID } from 'node:crypto'
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import type { BotItemCommentImage } from '#shared/bots/items/bot-items'
import type Database from '../../../../sqlite/sync-database'
import type {
  DelegatedQuestionEscalationReason,
  DelegatedQuestionHopNote,
  DelegatedQuestionStatus
} from '../../../../bots/requests/delegated-question-types'
import type { BotRequestOutcome } from './bot-request-outcomes'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { everyColumnOf } from '../row-column-lists'

export type DelegatedQuestionRow = {
  id: string
  origin_item_uid: string
  origin_item_number: number
  origin_bot_id: string
  origin_chat_id: string
  origin_handoff_id: string | null
  dedupe_key: string
  goal: string
  blocker: string
  ask_json: string | null
  images_json: string | null
  hop_notes_json: string
  status: DelegatedQuestionStatus
  current_bot_id: string | null
  current_chat_id: string | null
  current_handoff_id: string | null
  current_message_id: string | null
  visited_bots_json: string
  visited_handoffs_json: string
  hop_count: number
  needs_you_item_uid: string | null
  needs_you_event_id: number | null
  escalation_reason: DelegatedQuestionEscalationReason | null
  answer_source: 'bot' | 'owner' | null
  answer_bot_id: string | null
  answer_body: string | null
  answer_delivered_at: string | null
  created_at: string
  updated_at: string
}

export type StrandedDelegatedQuestionRow = DelegatedQuestionRow & {
  hop_outcome: BotRequestOutcome | null
}

const COLUMNS = everyColumnOf<DelegatedQuestionRow>()([
  'id',
  'origin_item_uid',
  'origin_item_number',
  'origin_bot_id',
  'origin_chat_id',
  'origin_handoff_id',
  'dedupe_key',
  'goal',
  'blocker',
  'ask_json',
  'images_json',
  'hop_notes_json',
  'status',
  'current_bot_id',
  'current_chat_id',
  'current_handoff_id',
  'current_message_id',
  'visited_bots_json',
  'visited_handoffs_json',
  'hop_count',
  'needs_you_item_uid',
  'needs_you_event_id',
  'escalation_reason',
  'answer_source',
  'answer_bot_id',
  'answer_body',
  'answer_delivered_at',
  'created_at',
  'updated_at'
])

const QUALIFIED_COLUMNS = COLUMNS.split(', ')
  .map((column) => `dq.${column}`)
  .join(', ')

export type CreateDelegatedQuestionInput = {
  id?: string
  originItemUid: string
  originItemNumber: number
  originBotId: string
  originChatId: string
  originHandoffId: string | null
  dedupeKey: string
  goal: string
  blocker: string
  ask?: BotItemAsk
  images?: readonly BotItemCommentImage[]
  hopNotes?: readonly DelegatedQuestionHopNote[]
  status: 'routing' | 'escalated_needs_you'
  currentBotId?: string | null
  currentChatId?: string | null
  currentHandoffId?: string | null
  currentMessageId?: string | null
  visitedBots: readonly string[]
  visitedHandoffs: readonly string[]
  hopCount?: number
  escalationReason?: DelegatedQuestionEscalationReason | null
}

export type CreateOrReuseDelegatedQuestionResult =
  | { kind: 'created'; row: DelegatedQuestionRow }
  | { kind: 'reused'; row: DelegatedQuestionRow }

export type SetDelegatedQuestionHopInput = {
  expectedMessageId?: string | null
  currentBotId: string
  currentChatId: string
  currentHandoffId: string | null
  currentMessageId: string
  visitedBots: readonly string[]
  visitedHandoffs: readonly string[]
  hopCount: number
  hopNotes: readonly DelegatedQuestionHopNote[]
}

/** Stable deduplication key for retries of the same pending question (including images) on an item. */
export function delegatedQuestionDedupeKey(
  originItemUid: string,
  comment: string | undefined,
  ask: BotItemAsk | undefined,
  images?: readonly Pick<BotItemCommentImage, 'path'>[]
): string {
  const normalizedComment = (comment ?? '').trim().replace(/\s+/g, ' ')
  const normalizedAsk = ask
    ? {
        context: (ask.context ?? '').trim().replace(/\s+/g, ' '),
        questions: ask.questions.map((q) => ({
          prompt: q.prompt.trim().replace(/\s+/g, ' '),
          options: q.options.map((o) => ({
            label: o.label.trim().replace(/\s+/g, ' '),
            ...(o.detail ? { detail: o.detail.trim().replace(/\s+/g, ' ') } : {})
          })),
          ...(q.recommended !== undefined ? { recommended: q.recommended } : {}),
          ...(q.multi ? { multi: true } : {})
        }))
      }
    : null
  const normalizedImages = (images ?? [])
    .map((image) => image.path.trim())
    .filter(Boolean)
    .toSorted()
  return createHash('sha256')
    .update(JSON.stringify([originItemUid, normalizedComment, normalizedAsk, normalizedImages]))
    .digest('hex')
}

export function parseDelegatedQuestionHopNotes(raw: string): DelegatedQuestionHopNote[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only DelegatedQuestionStore writes hop_notes_json.
    return Array.isArray(parsed) ? (parsed as DelegatedQuestionHopNote[]) : []
  } catch {
    return []
  }
}

export function parseDelegatedQuestionStringList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : []
  } catch {
    return []
  }
}

export function parseDelegatedQuestionAsk(raw: string | null): BotItemAsk | undefined {
  if (!raw) {
    return undefined
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only validated BotItemAsk is written to ask_json.
    return JSON.parse(raw) as BotItemAsk
  } catch {
    return undefined
  }
}

export function parseDelegatedQuestionImages(raw: string | null): BotItemCommentImage[] {
  if (!raw) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only admitted BotItemCommentImage[] is written to images_json.
    return Array.isArray(parsed) ? (parsed as BotItemCommentImage[]) : []
  } catch {
    return []
  }
}

export class DelegatedQuestionStore {
  constructor(private readonly db: Database.Database) {}

  /** Executes a multi-table delegated-question mutation atomically inside a lifecycle savepoint. */
  runAtomic<T>(operation: string, write: () => T): T {
    return runLifecycleWriteTransaction(this.db, operation, write)
  }

  get(id: string): DelegatedQuestionRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of DelegatedQuestionRow.
    return this.db.prepare(`SELECT ${COLUMNS} FROM delegated_questions WHERE id = ?`).get(id) as
      | DelegatedQuestionRow
      | undefined
  }

  getOpenByOriginAndDedupeKey(
    originItemUid: string,
    dedupeKey: string
  ): DelegatedQuestionRow | undefined {
    return this.listOpen({ originItemUid, dedupeKey })[0]
  }

  getByCurrentMessageId(messageId: string, routingOnly = false): DelegatedQuestionRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of DelegatedQuestionRow.
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM delegated_questions
         WHERE current_message_id = ? AND (? = 0 OR status = 'routing')
         ORDER BY rowid DESC LIMIT 1`
      )
      .get(messageId, routingOnly ? 1 : 0) as DelegatedQuestionRow | undefined
  }

  getRoutingByCurrentMessageId(messageId: string): DelegatedQuestionRow | undefined {
    return this.getByCurrentMessageId(messageId, true)
  }

  listOpen(filter: {
    originItemUid?: string
    dedupeKey?: string
    currentBotId?: string
    status?: 'routing' | 'escalated_needs_you'
  }): DelegatedQuestionRow[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of DelegatedQuestionRow.
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM delegated_questions
         WHERE status IN ('routing', 'escalated_needs_you')
           AND (? IS NULL OR status = ?)
           AND (? IS NULL OR origin_item_uid = ?)
           AND (? IS NULL OR dedupe_key = ?)
           AND (? IS NULL OR current_bot_id = ?)
         ORDER BY rowid ASC`
      )
      .all(
        filter.status ?? null,
        filter.status ?? null,
        filter.originItemUid ?? null,
        filter.originItemUid ?? null,
        filter.dedupeKey ?? null,
        filter.dedupeKey ?? null,
        filter.currentBotId ?? null,
        filter.currentBotId ?? null
      ) as DelegatedQuestionRow[]
  }

  listOpenByOriginItem(originItemUid: string): DelegatedQuestionRow[] {
    return this.listOpen({ originItemUid })
  }

  listRoutingByCurrentBot(currentBotId: string): DelegatedQuestionRow[] {
    return this.listOpen({ currentBotId, status: 'routing' })
  }

  /** Lists routing rows whose hop never bound or already settled as unanswered/dropped, plus
   *  escalated rows whose Needs you event write was interrupted before attaching. */
  listStrandedForRecovery(): StrandedDelegatedQuestionRow[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: QUALIFIED_COLUMNS plus o.outcome match StrandedDelegatedQuestionRow.
    return this.db
      .prepare(
        `SELECT ${QUALIFIED_COLUMNS}, o.outcome AS hop_outcome
         FROM delegated_questions dq
         LEFT JOIN bot_request_outcomes o ON o.message_id = dq.current_message_id
         WHERE (dq.status = 'routing' AND (dq.current_message_id IS NULL OR o.outcome IN ('unanswered', 'dropped')))
            OR (dq.status = 'escalated_needs_you' AND dq.needs_you_event_id IS NULL)
         ORDER BY dq.rowid ASC`
      )
      .all() as StrandedDelegatedQuestionRow[]
  }

  /** Atomically creates a delegated question or reuses the open row matching `(origin_item_uid, dedupe_key)`. */
  createOrReuse(input: CreateDelegatedQuestionInput): CreateOrReuseDelegatedQuestionResult {
    const id = input.id ?? `dq_${randomUUID()}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING COLUMNS names every column of DelegatedQuestionRow.
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO delegated_questions (
           id, origin_item_uid, origin_item_number, origin_bot_id, origin_chat_id,
           origin_handoff_id, dedupe_key, goal, blocker, ask_json, images_json,
           hop_notes_json, status, current_bot_id, current_chat_id, current_handoff_id,
           current_message_id, visited_bots_json, visited_handoffs_json, hop_count,
           escalation_reason
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING ${COLUMNS}`
      )
      .get(
        id,
        input.originItemUid,
        input.originItemNumber,
        input.originBotId,
        input.originChatId,
        input.originHandoffId,
        input.dedupeKey,
        input.goal,
        input.blocker,
        input.ask ? JSON.stringify(input.ask) : null,
        input.images?.length ? JSON.stringify(input.images) : null,
        JSON.stringify(input.hopNotes ?? []),
        input.status,
        input.currentBotId ?? null,
        input.currentChatId ?? null,
        input.currentHandoffId ?? null,
        input.currentMessageId ?? null,
        JSON.stringify([...new Set(input.visitedBots)]),
        JSON.stringify([...new Set(input.visitedHandoffs)]),
        input.hopCount ?? 0,
        input.escalationReason ?? null
      ) as DelegatedQuestionRow | undefined
    if (inserted) {
      return { kind: 'created', row: inserted }
    }
    const existing = this.getOpenByOriginAndDedupeKey(input.originItemUid, input.dedupeKey)
    if (existing) {
      return { kind: 'reused', row: existing }
    }
    return { kind: 'created', row: this.get(id)! }
  }

  /** Advances or binds the active hop while routing, optionally guarding `current_message_id` via CAS. */
  setCurrentHop(id: string, input: SetDelegatedQuestionHopInput): boolean {
    const checkExpected = input.expectedMessageId !== undefined ? 1 : 0
    const { changes } = this.db
      .prepare(
        `UPDATE delegated_questions
         SET current_bot_id = ?,
             current_chat_id = ?,
             current_handoff_id = ?,
             current_message_id = ?,
             visited_bots_json = ?,
             visited_handoffs_json = ?,
             hop_count = ?,
             hop_notes_json = ?,
             updated_at = datetime('now')
         WHERE id = ? AND status = 'routing'
           AND (? = 0 OR current_message_id IS ?)`
      )
      .run(
        input.currentBotId,
        input.currentChatId,
        input.currentHandoffId,
        input.currentMessageId,
        JSON.stringify([...new Set(input.visitedBots)]),
        JSON.stringify([...new Set(input.visitedHandoffs)]),
        input.hopCount,
        JSON.stringify(input.hopNotes),
        id,
        checkExpected,
        input.expectedMessageId ?? null
      )
    return changes > 0
  }

  /** Atomically claims single bot-answer delivery; fails once answered, escalated, or canceled. */
  recordBotAnswer(
    id: string,
    input: { expectedMessageId?: string; answerBotId: string; answerBody: string }
  ): { claimed: boolean; row?: DelegatedQuestionRow } {
    const expected = input.expectedMessageId ?? null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING COLUMNS names every column of DelegatedQuestionRow.
    const row = this.db
      .prepare(
        `UPDATE delegated_questions
         SET status = 'answered_by_bot',
             answer_source = 'bot',
             answer_bot_id = ?,
             answer_body = ?,
             answer_delivered_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ? AND status = 'routing' AND answer_delivered_at IS NULL
           AND (? IS NULL OR current_message_id = ?)
         RETURNING ${COLUMNS}`
      )
      .get(input.answerBotId, input.answerBody, id, expected, expected) as
      | DelegatedQuestionRow
      | undefined
    return row ? { claimed: true, row } : { claimed: false }
  }

  /** Atomically claims at-most-once escalation from `routing` to `escalated_needs_you`. */
  claimEscalation(
    id: string,
    input: {
      reason: DelegatedQuestionEscalationReason
      hopNotes?: readonly DelegatedQuestionHopNote[]
      expectedMessageId?: string
    }
  ): { claimed: boolean; row?: DelegatedQuestionRow } {
    const notesJson = input.hopNotes ? JSON.stringify(input.hopNotes) : null
    const expected = input.expectedMessageId ?? null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING COLUMNS names every column of DelegatedQuestionRow.
    const row = this.db
      .prepare(
        `UPDATE delegated_questions
         SET status = 'escalated_needs_you',
             escalation_reason = ?,
             hop_notes_json = COALESCE(?, hop_notes_json),
             updated_at = datetime('now')
         WHERE id = ? AND status = 'routing'
           AND (? IS NULL OR current_message_id = ?)
         RETURNING ${COLUMNS}`
      )
      .get(input.reason, notesJson, id, expected, expected) as DelegatedQuestionRow | undefined
    return row ? { claimed: true, row } : { claimed: false }
  }

  attachNeedsYouEvent(id: string, itemUid: string, eventId: number | null): void {
    this.db
      .prepare(
        `UPDATE delegated_questions
         SET needs_you_item_uid = ?,
             needs_you_event_id = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(itemUid, eventId, id)
  }

  /** Marks escalated Needs you row(s) on `originItemUid` resolved by the human owner. */
  recordOwnerAnswer(originItemUid: string, answerBody?: string): number {
    return Number(
      this.db
        .prepare(
          `UPDATE delegated_questions
           SET status = 'answered_by_owner',
               answer_source = 'owner',
               answer_body = COALESCE(?, answer_body),
               answer_delivered_at = COALESCE(answer_delivered_at, datetime('now')),
               updated_at = datetime('now')
           WHERE origin_item_uid = ? AND status = 'escalated_needs_you'`
        )
        .run(answerBody ?? null, originItemUid).changes
    )
  }

  private cancelWhere(filter: {
    id?: string
    originItemUid?: string
    originBotId?: string
  }): DelegatedQuestionRow[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING COLUMNS names every column of DelegatedQuestionRow.
    return this.db
      .prepare(
        `UPDATE delegated_questions
         SET status = 'canceled', updated_at = datetime('now')
         WHERE status IN ('routing', 'escalated_needs_you')
           AND (? IS NULL OR id = ?)
           AND (? IS NULL OR origin_item_uid = ?)
           AND (? IS NULL OR origin_bot_id = ?)
         RETURNING ${COLUMNS}`
      )
      .all(
        filter.id ?? null,
        filter.id ?? null,
        filter.originItemUid ?? null,
        filter.originItemUid ?? null,
        filter.originBotId ?? null,
        filter.originBotId ?? null
      ) as DelegatedQuestionRow[]
  }

  cancelById(id: string): DelegatedQuestionRow | undefined {
    return this.cancelWhere({ id })[0]
  }

  cancelByOriginItem(originItemUid: string): DelegatedQuestionRow[] {
    return this.cancelWhere({ originItemUid })
  }

  cancelByOriginBot(originBotId: string): DelegatedQuestionRow[] {
    return this.cancelWhere({ originBotId })
  }
}
