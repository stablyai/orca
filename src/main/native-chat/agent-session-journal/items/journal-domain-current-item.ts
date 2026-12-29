import { capJournalToolOutput } from '../output/journal-tool-output-cap'
import { extractJournalItemOwner } from './journal-item-owner-column'
import { isAgentSessionContextClear } from '../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { beforeJournalRequestWrite } from '../request-failures/journal-writer-request-events'
import {
  JOURNAL_DOMAIN_ITEM_COLUMNS,
  journalDomainItemColumns
} from './journal-domain-item-read-columns'
import { journalDomainItemPlacement } from './journal-domain-item-placement'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isRecord } from '#shared/validation/record'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { writeJournalDomainItemNames } from './journal-domain-item-names'
import {
  journalDomainStopNote,
  refreshJournalDomainStopNotes
} from '../stops/journal-domain-stop-notes'
import {
  journalDomainQueueFailure,
  refreshJournalDomainQueueFailureReports
} from '../queued-messages/journal-domain-queue-failures'
import { isTurnOrClear, reportedTurnItemId } from '../queued-messages/journal-queue-failure-policy'
import { isStructuredAgentSessionCommandEntry } from '../../../../shared/agent-session/requests/structured-agent-session-command-entry'
import type { JournalStopSettleFact } from '../writing/journal-writer-host-facts'
import { normalizeJournalDomainItemBody } from './journal-domain-item-normalization'
import { observeJournalDomainTurnScope } from '../chat-reads/journal-domain-turn-scope'
import {
  observeJournalDomainInputItem,
  refreshJournalDomainAcceptedHandover,
  type JournalDomainInputItemObservation
} from '../input-order/journal-domain-input-ends'
import { invalidateJournalDomainQueue } from '../queued-messages/journal-domain-queue-revision'
import { readAgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-body-admission'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { foldJournalTurnTextTails } from '../text-tail/journal-text-tail'
import { writeJournalDomainItemRow } from './journal-domain-item-row-write'
import {
  hydrateJournalStoredItem,
  journalStoredItemRow,
  readJournalStoredItem
} from './journal-stored-output-rows'

const MAX_AGY_CURSOR_LENGTH = 4096
const MAX_LAUNCH_MODEL_LENGTH = 256
const ANTIGRAVITY_PLACEHOLDER_MODEL_RE = /^MODEL_PLACEHOLDER_M\d+$/i

function normalizeLaunchModel(
  model: string | null | undefined,
  rejectPlaceholderAndDefault = false
): string | undefined {
  if (typeof model !== 'string') {
    return undefined
  }
  const trimmed = model.trim()
  if (!trimmed || trimmed.length > MAX_LAUNCH_MODEL_LENGTH) {
    return undefined
  }
  if (
    rejectPlaceholderAndDefault &&
    (trimmed.toLowerCase() === 'default' || ANTIGRAVITY_PLACEHOLDER_MODEL_RE.test(trimmed))
  ) {
    return undefined
  }
  return trimmed
}

/** Pure parser for the Antigravity ACP cursor's `model` field (keeps the SQL journal worker dependency-free). */
function readAntigravityCursorModel(cursor: string): string | undefined {
  if (!cursor || cursor.length > MAX_AGY_CURSOR_LENGTH) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(cursor)
    if (
      !isRecord(parsed) ||
      parsed.v !== 1 ||
      (parsed.auth !== 'agy-login' &&
        parsed.auth !== 'gemini-api-key' &&
        parsed.auth !== 'agent-platform')
    ) {
      return undefined
    }
    return typeof parsed.model === 'string' ? normalizeLaunchModel(parsed.model, true) : undefined
  } catch {
    return undefined
  }
}

/** Reads the session record's proven launch account and concrete model when pinning a newly created root turn. */
function readRootTurnLaunchFacts(
  db: Database.Database,
  sessionId: string,
  item: AgentJournalRenderItem,
  turnFence: number,
  recovered?: true
): { launchAccountJson?: string; launchModel?: string } {
  if (recovered || !isRootAgentJournalItem(item) || readAgentJournalTurn(item.body) === null) {
    return {}
  }
  const row = db
    .prepare(
      `SELECT
         json_extract(record_json, '$.launchedAccount') AS launched,
         json_extract(record_json, '$.lease.runtimeFence') AS runtime_fence,
         json_extract(record_json, '$.provider') AS provider,
         json_extract(record_json, '$.options.model') AS option_model,
         json_extract(record_json, '$.providerHandleChain[#-1].handle.agent') AS handle_agent,
         json_extract(record_json, '$.providerHandleChain[#-1].handle.transport') AS handle_transport,
         json_extract(record_json, '$.providerHandleChain[#-1].handle.resumeCursor') AS resume_cursor
       FROM agent_session_records WHERE session_id=? AND json_valid(record_json)`
    )
    .get(sessionId)
  if (!row) {
    return {}
  }
  let launchAccountJson: string | undefined
  if (typeof row.launched === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.launched)
      if (isAgentSessionLaunchedAccount(parsed) && parsed.fence === turnFence) {
        launchAccountJson = row.launched
      }
    } catch {
      // Ignore malformed persisted launch accounts.
    }
  }
  let launchModel: string | undefined
  if (launchAccountJson !== undefined || Number(row.runtime_fence) === turnFence) {
    const optionModel =
      typeof row.option_model === 'string' ? normalizeLaunchModel(row.option_model) : undefined
    if (row.provider === 'antigravity') {
      const concreteOptionModel = normalizeLaunchModel(optionModel, true)
      const cursorModel =
        row.handle_agent === 'antigravity' &&
        row.handle_transport === 'acp' &&
        typeof row.resume_cursor === 'string'
          ? readAntigravityCursorModel(row.resume_cursor)
          : undefined
      // Prefer the explicit option model over a potentially stale persisted cursor when cursor writes fail,
      // while still falling back to the cursor model for default-model sessions without options.model.
      launchModel = concreteOptionModel ?? cursorModel
    } else {
      launchModel = optionModel
    }
  }
  return {
    ...(launchAccountJson !== undefined ? { launchAccountJson } : {}),
    ...(launchModel !== undefined ? { launchModel } : {})
  }
}

/** Computes immutable root-turn launch columns once on first insert so later revisions cannot overwrite them. */
function rootTurnLaunchColumns(
  db: Database.Database,
  sessionId: string,
  item: AgentJournalRenderItem,
  input: Pick<
    JournalDomainCurrentItemWrite,
    'previous' | 'launchAccountJson' | 'launchModel' | 'executionOwner' | 'ownerFence' | 'recovered'
  >
): readonly (readonly [string, string])[] {
  if (input.previous) {
    return []
  }
  const explicitLaunchModel =
    !input.recovered && isRootAgentJournalItem(item) && readAgentJournalTurn(item.body) !== null
      ? normalizeLaunchModel(input.launchModel)
      : undefined
  const facts =
    input.launchAccountJson === undefined || explicitLaunchModel === undefined
      ? readRootTurnLaunchFacts(
          db,
          sessionId,
          item,
          input.executionOwner ?? input.ownerFence,
          input.recovered
        )
      : undefined
  const launchAccountJson = input.launchAccountJson ?? facts?.launchAccountJson
  const launchModel = explicitLaunchModel ?? facts?.launchModel
  return [
    ...(launchAccountJson != null ? ([['launch_account_json', launchAccountJson]] as const) : []),
    ...(launchModel != null ? ([['launch_model', launchModel]] as const) : [])
  ]
}

export type JournalDomainCurrentItemWrite = {
  item: AgentJournalRenderItem
  previous?: { item: AgentJournalRenderItem; ordinal: number; hidden: boolean }
  ordinal?: number
  hidden: boolean
  ownerFence: number
  executionOwner?: number | null
  recovered?: true
  /** Immutable host-only launch account reference pinned once on root turn creation. */
  launchAccountJson?: string | null
  /** Immutable concrete model pinned once on root turn creation. */
  launchModel?: string | null
  writtenSequence?: number
  stopSettle?: JournalStopSettleFact
  inputObservation?: JournalDomainInputItemObservation
}

function nextJournalDomainItemOrdinal(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): number {
  if (!db.isTransaction) {
    throw new Error('journal item ordinal requires its writer transaction')
  }
  return Number(
    db
      .prepare(`SELECT COALESCE(MAX(ordinal),0)+1 AS ordinal
    FROM journal_items WHERE session_id=? AND epoch=?`)
      .get(target.sessionId, target.epoch)!.ordinal
  )
}

/** The owning command chooses revision, placement and authority before its one event append. */
export function writeJournalDomainCurrentItem(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  write: JournalDomainCurrentItemWrite
): AgentJournalRenderItem[] {
  if (!db.isTransaction) {
    throw new Error('journal item persistence requires its writer transaction')
  }
  // A stored form handed back is written from its text, so every derived column stays exact.
  const input = {
    ...write,
    item: hydrateJournalStoredItem(db, [target.sessionId, target.epoch], write.item)
  }
  const body = normalizeJournalDomainItemBody(
    db,
    target,
    input.item,
    input.previous?.item,
    input.stopSettle
  )
  const item = capJournalToolOutput(
    body === input.item.body ? input.item : { ...input.item, body },
    input.previous?.item
  )
  if (readAgentJournalItemBody(item.body) !== 'readable') {
    throw new AgentSessionJournalError(
      'journal_row_rejected',
      `journal item for ${target.sessionId} is not readable`
    )
  }
  if (
    readAgentJournalTurn(item.body) ||
    readAgentJournalTurn(input.previous?.item.body) ||
    isAgentSessionContextClear(item.body)
  ) {
    beforeJournalRequestWrite(db, target, 'turn', item.itemId)
  }
  const prefix = [target.sessionId, target.epoch] as const
  const ordinal =
    input.ordinal ?? input.previous?.ordinal ?? nextJournalDomainItemOrdinal(db, target)
  const stopNote = journalDomainStopNote(item, (id) => {
    if (id === input.item.itemId) {
      return item
    }
    const row = db
      .prepare(`SELECT payload_json, item_owner_json FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=COALESCE(
          (SELECT item_id FROM journal_item_aliases
            WHERE session_id=? AND epoch=? AND provider_item_id=?),?)`)
      .get(...prefix, ...prefix, id, id)
    return row
      ? readJournalStoredItem(db, prefix, row.payload_json, undefined, row.item_owner_json)
      : undefined
  })
  const next = stopNote.item
  const sequence = input.writtenSequence ?? next.sequence
  const failure = journalDomainQueueFailure(db, target, item, input.previous?.item, sequence)
  const previousReport =
    input.previous && reportedTurnItemId(input.previous.item) !== null
      ? db
          .prepare(`SELECT queue_failure_report_turn_item_id FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=?`)
          .get(...prefix, next.itemId)
      : undefined
  const extractedItem = extractJournalItemOwner(item)
  const extractedNext = next === item ? extractedItem : extractJournalItemOwner(next)
  const payload = JSON.stringify(extractedItem.item)
  const columns = journalDomainItemColumns(
    extractedItem.item,
    payload,
    extractedNext.item,
    'serializedItem'
  )
  const { metadata } = columns
  const row = journalStoredItemRow(db, prefix, extractedItem.item, payload, columns.values)
  const launchColumns = rootTurnLaunchColumns(db, target.sessionId, next, input)
  writeJournalDomainItemRow(db, prefix, next.itemId, [
    ['ordinal', ordinal],
    ['revision', next.revision],
    ['sequence', next.sequence],
    ['sequence_index', next.sequenceIndex ?? 0],
    ['owner_fence', input.ownerFence],
    ['execution_owner', input.executionOwner ?? null],
    // Pin launch_account_json and launch_model only on first insert so later revisions cannot overwrite them.
    ...launchColumns,
    ['payload_json', row.payload],
    ['hidden', Number(input.hidden)],
    ['original_stop_note_json', stopNote.originalStopNoteJson],
    ['queue_command_turn', failure.commandTurn],
    ['queue_failed_outcome', failure.failedOutcome],
    ['queue_failed_at', failure.failedAt],
    ['queue_failure_witnessed_through', failure.witnessedThrough],
    ['queue_failure_report_turn_item_id', failure.reportTurnItemId],
    ['placement_json', journalDomainItemPlacement(next)],
    ...JOURNAL_DOMAIN_ITEM_COLUMNS.map((column, index) => [column, row.values[index]] as const),
    // A rewrite of a row whose output is already saved keeps its blob.
    ...(row.keep ? [] : [['output_blob', row.blob] as const]),
    ['item_owner_json', extractedItem.ownerJson]
  ])
  writeJournalDomainItemNames(
    db,
    target,
    next,
    { ordinal, hidden: input.hidden },
    metadata.namedSubagentIds,
    input.previous
  )
  observeJournalDomainTurnScope(db, target, next.itemId, input.previous?.item, next)
  if (input.inputObservation && item.itemId === input.inputObservation.itemId) {
    observeJournalDomainInputItem(db, target, item, input.inputObservation)
  }
  refreshJournalDomainAcceptedHandover(db, target, next.itemId)
  foldJournalTurnTextTails(db, target, next, input.previous?.item)
  const oldReport =
    previousReport?.queue_failure_report_turn_item_id == null
      ? null
      : String(previousReport.queue_failure_report_turn_item_id)
  if (oldReport !== failure.reportTurnItemId || input.previous?.hidden !== input.hidden) {
    refreshJournalDomainQueueFailureReports(
      db,
      target,
      [oldReport, failure.reportTurnItemId],
      sequence
    )
  }
  if (
    isTurnOrClear(next) ||
    isTurnOrClear(input.previous?.item) ||
    next.body.kind === 'approval' ||
    next.body.kind === 'question' ||
    input.previous?.item.body.kind === 'approval' ||
    input.previous?.item.body.kind === 'question' ||
    (metadata.root && next.body.kind === 'message' && next.body.role === 'user') ||
    (input.previous?.item.body.kind === 'message' && input.previous.item.body.role === 'user') ||
    isStructuredAgentSessionCommandEntry(next.body) ||
    isStructuredAgentSessionCommandEntry(input.previous?.item.body) ||
    oldReport !== null ||
    failure.reportTurnItemId !== null
  ) {
    invalidateJournalDomainQueue(db, target, sequence)
  }
  return [
    next,
    ...(readAgentJournalTurn(next.body) || readAgentJournalTurn(input.previous?.item.body)
      ? refreshJournalDomainStopNotes(
          db,
          target,
          [next.itemId],
          new Map([[next.itemId, input.previous?.item]])
        )
      : [])
  ]
}
