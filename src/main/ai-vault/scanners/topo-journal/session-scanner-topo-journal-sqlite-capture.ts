import type { Hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { timedSqliteStatement } from '../../../native-chat/agent-session-journal/journal-read-snapshot-span'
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
  TopoJournalCaptureResume,
  TopoJournalCaptureValue
} from './topo-journal-sqlite-protocol'
import {
  createTopoJournalPrefixHasher,
  updateTopoJournalPrefixHash,
  verifyTopoJournalPrefixHash,
  type TopoJournalPrefixScope
} from './session-scanner-topo-journal-prefix-hash'
import {
  buildRowDecoder,
  buildTailSeqColumn,
  createJournalAccumulator,
  populatePreviewMetadata,
  readTopoJournalVisibleMessages,
  VISIBLE_MESSAGE_WHERE,
  type TopoJournalReadArgs
} from './session-scanner-topo-journal-sqlite-read'

type TopoJournalCaptureArgs = Omit<TopoJournalReadArgs, 'fullFirstUserPrompt'> & {
  resume?: TopoJournalCaptureResume
}

type TopoJournalCaptureOutcome = {
  session: AiVaultSession | null
  mode: 'append' | 'replace'
  committedSequence: number
  prefixHash?: string
}

type CaptureContext = TopoJournalPrefixScope & {
  args: TopoJournalCaptureArgs
  sink: TranscriptMessageSink
  projection: string
  decodeRow: ReturnType<typeof buildRowDecoder>
}

const EMPTY_OUTCOME: TopoJournalCaptureOutcome = {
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
      ctx.args.topoSessionId,
      ctx.header.epoch,
      ...ctx.floorParams,
      ...(afterSequence === null ? [] : [afterSequence]),
      OPENCODE_CAPTURE_RECORD_LIMIT + 1
    )
  if (rows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
    throw new Error(
      `Topo journal capture exceeded ${OPENCODE_CAPTURE_RECORD_LIMIT} messages; no partial read was published.`
    )
  }
  for (const raw of rows) {
    const record = asRecord(raw)
    updateTopoJournalPrefixHash(hasher, record)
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
    topoSessionId: args.topoSessionId,
    visible: ctx,
    projection: ctx.projection,
    fullFirstUserPrompt: false,
    accumulator,
    decodeRow: ctx.decodeRow
  })
  const finalized = finalizeSession(accumulator, args.platform)
  return finalized && { ...finalized, resumeCommand: '' }
}

function captureTopoJournalSessionInSnapshot(
  db: SyncDatabase,
  args: TopoJournalCaptureArgs,
  sink: TranscriptMessageSink
): TopoJournalCaptureOutcome {
  const visible = readTopoJournalVisibleMessages(db, {
    topoSessionId: args.topoSessionId,
    folderWorkspacePathsById: args.folderWorkspacePathsById
  })
  if (!visible) {
    return EMPTY_OUTCOME
  }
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
    decodeRow: buildRowDecoder(db, hasTailTable, args.topoSessionId, header.epoch)
  }
  const resume = args.resume
  // The hash covers epoch and /clear floor, so a fork or new /clear mismatches and replaces every visible message.
  const verifiedPrefix = resume ? verifyTopoJournalPrefixHash({ ...ctx, resume }) : null
  const afterSequence = verifiedPrefix && resume ? resume.afterSequence : null
  const hasher = verifiedPrefix ?? createTopoJournalPrefixHasher(header.epoch, contextFloor)
  streamVisibleMessages(ctx, hasher, afterSequence)
  const session = visibleSession(ctx)
  if (!session) {
    return EMPTY_OUTCOME
  }
  return {
    session,
    mode: afterSequence === null ? 'replace' : 'append',
    committedSequence: header.headerLastSequence,
    prefixHash: hasher.digest('hex')
  }
}

export function captureTopoJournalSqliteSession(
  args: TopoJournalCaptureArgs
): TopoJournalCaptureValue {
  if (!existsSync(args.dbPath)) {
    return { ...EMPTY_OUTCOME, messages: [] }
  }
  const { result, messages } = captureWithTextBudget('Topo journal', (sink) =>
    readOpenCodeDatabase({
      dbPath: args.dbPath,
      read: (db) =>
        timedSqliteStatement(args.onSnapshot, () => {
          db.exec('BEGIN')
          try {
            return captureTopoJournalSessionInSnapshot(db, args, sink)
          } finally {
            db.exec('ROLLBACK')
          }
        })
    })
  )
  return { ...result, messages }
}
