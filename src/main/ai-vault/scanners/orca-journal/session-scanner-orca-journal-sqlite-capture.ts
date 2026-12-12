import { existsSync } from 'node:fs'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { timedSqliteStatement } from '../../../native-chat/agent-session-journal/journal-read-snapshot-span'
import type SyncDatabase from '../../../sqlite/sync-database'
import { tableExists } from '../../../opencode-usage/schema-helpers'
import { asRecord } from '../../parsing/session-record-fields'
import { finalizeSession } from '../../parsing/session-scanner-accumulator'
import { addDecodedSessionMessage } from '../../parsing/session-scanner-messages'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import {
  captureWithTextBudget,
  OPENCODE_CAPTURE_RECORD_LIMIT
} from '../opencode/sqlite/opencode-transcript-capture-limits'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import {
  NO_TRANSCRIPT_MESSAGES,
  type TranscriptMessageSink
} from '../../transcripts/session-transcript-consumers'
import { transcriptMessagesFromDecodedMessage } from '../../transcripts/session-transcript-message-content'
import type {
  OrcaJournalCaptureResume,
  OrcaJournalCaptureValue
} from './orca-journal-sqlite-protocol'
import {
  createOrcaJournalPrefixHasher,
  resolveSettledCaptureBound,
  updateOrcaJournalPrefixHash,
  verifyOrcaJournalPrefixHash
} from './session-scanner-orca-journal-prefix-hash'
import {
  buildRowDecoder,
  buildTailSeqColumn,
  createJournalAccumulator,
  decodedTextParts,
  latestContextClearSequence,
  populatePreviewMetadata,
  readOrcaJournalHeader,
  VISIBLE_MESSAGE_WHERE,
  type OrcaJournalHeader,
  type OrcaJournalReadArgs
} from './session-scanner-orca-journal-sqlite-read'

export type OrcaJournalCaptureArgs = Omit<OrcaJournalReadArgs, 'fullFirstUserPrompt'> & {
  resume?: OrcaJournalCaptureResume
}

type OrcaJournalCaptureOutcome = {
  session: AiVaultSession | null
  mode: 'append' | 'replace'
  previousSequence: number
  committedSequence: number
  prefixHash?: string
}

type CaptureContext = {
  db: SyncDatabase
  args: OrcaJournalCaptureArgs
  sink: TranscriptMessageSink
  header: OrcaJournalHeader
  contextFloor: number | null
  floorClause: string
  floorParams: readonly number[]
  upperSequence: number | null
  upperClause: string
  upperParams: readonly number[]
  boundClause: string
  boundParams: readonly number[]
  settledCount: number
  tailSeqColumn: string
  projection: string
  decodeRow: ReturnType<typeof buildRowDecoder>
}

const EMPTY_OUTCOME: OrcaJournalCaptureOutcome = {
  session: null,
  mode: 'replace',
  previousSequence: 0,
  committedSequence: 0
}

function tryIncrementalOrcaJournalCapture(
  ctx: CaptureContext,
  resume: OrcaJournalCaptureResume
): OrcaJournalCaptureOutcome | null {
  const { db, args, header, contextFloor, floorClause, floorParams } = ctx
  const hasher = verifyOrcaJournalPrefixHash(
    db,
    args.orcaSessionId,
    header.epoch,
    VISIBLE_MESSAGE_WHERE,
    floorClause,
    floorParams,
    ctx.tailSeqColumn,
    contextFloor,
    resume
  )
  if (!hasher) {
    return null
  }
  const deltaRows = db
    .prepare(
      `SELECT ${ctx.projection} FROM journal_items
       WHERE ${VISIBLE_MESSAGE_WHERE}${floorClause} AND sequence > ?${ctx.upperClause}
       ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT ?`
    )
    .all(
      args.orcaSessionId,
      header.epoch,
      ...floorParams,
      resume.afterSequence,
      ...ctx.upperParams,
      OPENCODE_CAPTURE_RECORD_LIMIT + 1
    )
  if (deltaRows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
    throw new Error(
      `Orca journal capture exceeded ${OPENCODE_CAPTURE_RECORD_LIMIT} messages; no partial read was published.`
    )
  }
  let maxDeltaSequence = resume.afterSequence
  for (const raw of deltaRows) {
    const record = asRecord(raw)
    const seq = updateOrcaJournalPrefixHash(hasher, record)
    if (seq > maxDeltaSequence) {
      maxDeltaSequence = seq
    }
    const decoded = ctx.decodeRow(record)
    if (!decoded) {
      continue
    }
    for (const message of transcriptMessagesFromDecodedMessage(decoded)) {
      ctx.sink.push(message)
    }
  }
  const accumulator = createJournalAccumulator(args, header, NO_TRANSCRIPT_MESSAGES)
  accumulator.messageCount = ctx.settledCount
  populatePreviewMetadata({
    db,
    orcaSessionId: args.orcaSessionId,
    epoch: header.epoch,
    projection: ctx.projection,
    boundClause: ctx.boundClause,
    boundParams: ctx.boundParams,
    messageCount: ctx.settledCount,
    fullFirstUserPrompt: false,
    accumulator,
    decodeRow: ctx.decodeRow
  })
  const finalized = finalizeSession(accumulator, args.platform)
  const session = finalized && { ...finalized, resumeCommand: '' }
  const committedSequence =
    ctx.upperSequence ?? Math.max(header.headerLastSequence, maxDeltaSequence)
  return {
    session,
    mode: 'append',
    previousSequence: resume.afterSequence,
    committedSequence,
    prefixHash: committedSequence > 0 ? hasher.digest('hex') : undefined
  }
}

function fullOrcaJournalCapture(ctx: CaptureContext): OrcaJournalCaptureOutcome {
  const { db, args, header, contextFloor } = ctx
  const rows = db
    .prepare(
      `SELECT ${ctx.projection} FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}${ctx.boundClause}
       ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT ?`
    )
    .all(args.orcaSessionId, header.epoch, ...ctx.boundParams, OPENCODE_CAPTURE_RECORD_LIMIT + 1)
  if (rows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
    throw new Error(
      `Orca journal capture exceeded ${OPENCODE_CAPTURE_RECORD_LIMIT} messages; no partial read was published.`
    )
  }
  const accumulator = createJournalAccumulator(args, header, ctx.sink)
  accumulator.messageCount = 0
  const hasher = createOrcaJournalPrefixHasher(header.epoch, contextFloor)
  let maxCapturedSequence = 0
  for (const raw of rows) {
    const record = asRecord(raw)
    const seq = updateOrcaJournalPrefixHash(hasher, record)
    if (seq > maxCapturedSequence) {
      maxCapturedSequence = seq
    }
    const decoded = ctx.decodeRow(record)
    if (!decoded) {
      continue
    }
    accumulator.messageCount += 1
    if (decoded.role === 'user' && !accumulator.title) {
      accumulator.title = normalizeTitleText(decodedTextParts(decoded).join('\n'))
    }
    addDecodedSessionMessage(accumulator, decoded)
  }
  const finalized = finalizeSession(accumulator, args.platform)
  const session = finalized && { ...finalized, resumeCommand: '' }
  if (!session) {
    return EMPTY_OUTCOME
  }
  const committedSequence =
    ctx.upperSequence ?? Math.max(header.headerLastSequence, maxCapturedSequence)
  return {
    session,
    mode: 'replace',
    previousSequence: 0,
    committedSequence,
    prefixHash: committedSequence > 0 ? hasher.digest('hex') : undefined
  }
}

function captureOrcaJournalSessionInSnapshot(
  db: SyncDatabase,
  args: OrcaJournalCaptureArgs,
  sink: TranscriptMessageSink
): OrcaJournalCaptureOutcome {
  const header = readOrcaJournalHeader(db, {
    orcaSessionId: args.orcaSessionId,
    folderWorkspacePathsById: args.folderWorkspacePathsById
  })
  if (!header) {
    return EMPTY_OUTCOME
  }
  const contextFloor = latestContextClearSequence(db, args.orcaSessionId, header.epoch)
  const floorClause = contextFloor === null ? '' : ' AND sequence > ?'
  const floorParams: readonly number[] = contextFloor === null ? [] : [contextFloor]
  const countRow = asRecord(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}${floorClause}`
      )
      .get(args.orcaSessionId, header.epoch, ...floorParams)
  )
  const messageCount = Number(countRow?.n ?? 0)
  if (messageCount <= 0) {
    return EMPTY_OUTCOME
  }
  const { upperSequence, settledCount } = resolveSettledCaptureBound(
    db,
    args.orcaSessionId,
    header.epoch,
    VISIBLE_MESSAGE_WHERE,
    floorClause,
    floorParams,
    messageCount
  )
  const upperClause = upperSequence === null ? '' : ' AND sequence <= ?'
  const upperParams: readonly number[] = upperSequence === null ? [] : [upperSequence]
  const hasTailTable = tableExists(db, 'journal_text_tail')
  const tailSeqColumn = buildTailSeqColumn(hasTailTable)
  const ctx: CaptureContext = {
    db,
    args,
    sink,
    header,
    contextFloor,
    floorClause,
    floorParams,
    upperSequence,
    upperClause,
    upperParams,
    boundClause: `${floorClause}${upperClause}`,
    boundParams: [...floorParams, ...upperParams],
    settledCount,
    tailSeqColumn,
    projection: `item_id, sequence, sequence_index, ordinal, revision, payload_json${tailSeqColumn}`,
    decodeRow: buildRowDecoder(db, hasTailTable, args.orcaSessionId, header.epoch)
  }
  const resume = args.resume
  const canTryAppend =
    resume !== undefined &&
    resume.afterSequence > 0 &&
    resume.prefixHash.length > 0 &&
    (contextFloor === null || contextFloor < resume.afterSequence) &&
    (header.headerLastSequence === 0 || resume.afterSequence <= header.headerLastSequence) &&
    (upperSequence === null || resume.afterSequence <= upperSequence)

  return (
    (canTryAppend && tryIncrementalOrcaJournalCapture(ctx, resume)) || fullOrcaJournalCapture(ctx)
  )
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
  const { prefixHash, ...rest } = result
  return { ...rest, messages, ...(prefixHash ? { prefixHash } : {}) }
}
