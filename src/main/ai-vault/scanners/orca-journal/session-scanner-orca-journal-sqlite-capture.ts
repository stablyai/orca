import type { Hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { timedSqliteStatement } from '../../../native-chat/agent-session-journal/sql-reader/journal-read-snapshot-span'
import type SyncDatabase from '../../../sqlite/sync-database'
import { tableExists } from '../../../opencode-usage/schema-helpers'
import { asRecord } from '../../parsing/session-record-fields'
import { finalizeSession } from '../../parsing/session-scanner-accumulator'
import {
  captureWithTextBudget,
  OPENCODE_CAPTURE_RECORD_LIMIT
} from '../opencode/sqlite/opencode-transcript-capture-limits'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { transcriptMessagesFromDecodedMessage } from '../../transcripts/session-transcript-message-content'
import type {
  OrcaJournalCaptureResume,
  OrcaJournalCaptureValue
} from './orca-journal-sqlite-protocol'
import {
  createOrcaJournalPrefixHasher,
  updateOrcaJournalPrefixHash,
  verifyOrcaJournalPrefixHash,
  type OrcaJournalPrefixScope
} from './session-scanner-orca-journal-prefix-hash'
import {
  buildRowDecoder,
  buildTailSeqColumn,
  createJournalAccumulator,
  populatePreviewMetadata,
  readOrcaJournalVisibleMessages,
  VISIBLE_MESSAGE_WHERE,
  type OrcaJournalReadArgs,
  type OrcaJournalVisibleMessages
} from './session-scanner-orca-journal-sqlite-read'

type OrcaJournalCaptureArgs = Omit<OrcaJournalReadArgs, 'fullFirstUserPrompt'> & {
  resume?: OrcaJournalCaptureResume
}

type OrcaJournalCaptureOutcome = Omit<OrcaJournalCaptureValue, 'messages'>

type CaptureContext = OrcaJournalPrefixScope & {
  args: OrcaJournalCaptureArgs
  sink: TranscriptMessageSink
  projection: string
  decodeRow: ReturnType<typeof buildRowDecoder>
}

const EMPTY_OUTCOME: OrcaJournalCaptureOutcome = {
  session: null,
  mode: 'replace',
  committedSequence: 0
}

/** Streams and hashes visible messages after afterSequence (all when null). */
function streamVisibleMessages(
  ctx: CaptureContext,
  hasher: Hash,
  afterSequence: number | null
): void {
  const afterClause = afterSequence === null ? '' : ' AND sequence > ?'
  const rows = ctx.db
    .prepare(
      `SELECT ${ctx.projection} FROM journal_items
       WHERE ${VISIBLE_MESSAGE_WHERE}${ctx.floorClause}${afterClause}
       ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT ?`
    )
    .all(
      ctx.args.orcaSessionId,
      ctx.header.epoch,
      ...ctx.floorParams,
      ...(afterSequence === null ? [] : [afterSequence]),
      OPENCODE_CAPTURE_RECORD_LIMIT + 1
    )
  if (rows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
    throw new Error(
      `Orca journal capture exceeded ${OPENCODE_CAPTURE_RECORD_LIMIT} messages; no partial read was published.`
    )
  }
  for (const raw of rows) {
    const record = asRecord(raw)
    updateOrcaJournalPrefixHash(hasher, record)
    const decoded = ctx.decodeRow(record)
    for (const message of decoded ? transcriptMessagesFromDecodedMessage(decoded) : []) {
      ctx.sink.push(message)
    }
  }
}

/** Append and replace describe the same visible messages, so both build metadata from them alike. */
function visibleSession(ctx: CaptureContext): AiVaultSession | null {
  const { args, header } = ctx
  const accumulator = createJournalAccumulator(args, header)
  accumulator.messageCount = ctx.messageCount
  populatePreviewMetadata({
    db: ctx.db,
    orcaSessionId: args.orcaSessionId,
    visible: ctx,
    projection: ctx.projection,
    fullFirstUserPrompt: false,
    accumulator,
    decodeRow: ctx.decodeRow
  })
  const finalized = finalizeSession(accumulator, args.platform)
  return finalized && { ...finalized, resumeCommand: '' }
}

/** Keep an existing settled prefix out of the mutable tail of a running root turn. */
function settledCaptureWindow(
  db: SyncDatabase,
  sessionId: string,
  visible: OrcaJournalVisibleMessages
): OrcaJournalVisibleMessages {
  const { header, floorClause, floorParams } = visible
  // Older running markers can be stale. Check the newest visible root before testing its state.
  const turn = asRecord(
    db
      .prepare(
        `SELECT sequence, lifecycle_state FROM journal_items INDEXED BY journal_items_turn_marker
         WHERE session_id = ? AND epoch = ? AND hidden = 0 AND turn_marker = 1 AND root = 1${floorClause}
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`
      )
      .get(sessionId, header.epoch, ...floorParams)
  )
  if (turn?.lifecycle_state !== 'running' || typeof turn.sequence !== 'number') {
    return visible
  }
  const running = turn.sequence
  // Count only the live tail. A chat with no prior history must be searchable immediately.
  const deferred = asRecord(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM journal_items INDEXED BY journal_items_root_position
         WHERE ${VISIBLE_MESSAGE_WHERE} AND sequence >= ?`
      )
      .get(sessionId, header.epoch, running)
  )?.n
  if (typeof deferred !== 'number' || deferred >= visible.messageCount) {
    return visible
  }
  return {
    ...visible,
    header: { ...header, headerLastSequence: Math.min(header.headerLastSequence, running - 1) },
    floorClause: `${floorClause} AND sequence < ?`,
    floorParams: [...floorParams, running],
    messageCount: visible.messageCount - deferred
  }
}

function captureOrcaJournalSessionInSnapshot(
  db: SyncDatabase,
  args: OrcaJournalCaptureArgs,
  sink: TranscriptMessageSink
): OrcaJournalCaptureOutcome {
  const discovered = readOrcaJournalVisibleMessages(db, {
    orcaSessionId: args.orcaSessionId,
    folderWorkspacePathsById: args.folderWorkspacePathsById,
    taskFolderRootsByWorkspaceId: args.taskFolderRootsByWorkspaceId
  })
  if (!discovered) {
    return EMPTY_OUTCOME
  }
  const visible = settledCaptureWindow(db, args.orcaSessionId, discovered)
  const { header, contextFloor } = visible
  const hasTailTable = tableExists(db, 'journal_text_tail')
  const tailSeqColumn = buildTailSeqColumn(hasTailTable)
  const ctx: CaptureContext = {
    ...visible,
    db,
    args,
    sink,
    tailSeqColumn,
    projection: `item_id, sequence, sequence_index, ordinal, revision, payload_json${tailSeqColumn}`,
    decodeRow: buildRowDecoder(db, hasTailTable, args.orcaSessionId, header.epoch)
  }
  const resume = args.resume
  // The hash covers epoch and /clear floor, so a fork or new /clear mismatches and replaces every visible message.
  const verifiedPrefix = resume ? verifyOrcaJournalPrefixHash({ ...ctx, resume }) : null
  const afterSequence = verifiedPrefix && resume ? resume.afterSequence : null
  const hasher = verifiedPrefix ?? createOrcaJournalPrefixHasher(header.epoch, contextFloor)
  streamVisibleMessages(ctx, hasher, afterSequence)
  const session = visibleSession(ctx)
  if (!session) {
    return EMPTY_OUTCOME
  }
  const historySession =
    visible.messageCount < discovered.messageCount
      ? visibleSession({ ...ctx, ...discovered })
      : null
  return {
    session,
    ...(historySession ? { historySession } : {}),
    mode: afterSequence === null ? 'replace' : 'append',
    committedSequence: header.headerLastSequence,
    prefixHash: hasher.digest('hex')
  }
}

export function captureOrcaJournalSqliteSession(
  args: OrcaJournalCaptureArgs
): OrcaJournalCaptureValue {
  if (!existsSync(args.dbPath)) {
    return { ...EMPTY_OUTCOME, messages: [] }
  }
  const { result, messages } = captureWithTextBudget('Orca journal', (sink) =>
    readOpenCodeDatabase({
      dbPath: args.dbPath,
      read: (db) =>
        timedSqliteStatement(args.onSnapshot, () => {
          db.exec('BEGIN')
          try {
            return captureOrcaJournalSessionInSnapshot(db, args, sink)
          } finally {
            db.exec('ROLLBACK')
          }
        })
    })
  )
  return { ...result, messages }
}
