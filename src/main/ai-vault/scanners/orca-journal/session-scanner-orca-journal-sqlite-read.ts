import { existsSync } from 'node:fs'
import { isAiVaultAgent, type AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { buildOrcaJournalSessionPath } from '#shared/ai-vault/session-display/orca-journal-session-path'
import { extractString } from '#shared/text/trimmed-string'
import { timedSqliteStatement } from '../../../native-chat/agent-session-journal/sql-reader/journal-read-snapshot-span'
import type SyncDatabase from '../../../sqlite/sync-database'
import { tableExists } from '../../../sqlite/sqlite-schema-probes'
import { asRecord } from '../../parsing/session-record-fields'
import {
  createAccumulator,
  finalizeSession,
  timestampIso,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import {
  addDecodedSessionMessage,
  recordSessionOpening,
  withPersonsWordsOnly
} from '../../parsing/session-scanner-messages'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { extractFullFirstUserPromptText } from '../../prompts/session-scanner-first-user-prompt'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type { DecodedSessionMessage } from '../../transcripts/session-decoded-message'
import { NO_TRANSCRIPT_MESSAGES } from '../../transcripts/session-transcript-consumers'
import { resolveOrcaJournalRecordCwd } from './orca-journal-sqlite-protocol'
import { decodeStoredJournalMessage } from './session-scanner-orca-journal-message-decode'

const PREVIEW_TURNS = 12
export const VISIBLE_MESSAGE_WHERE =
  "session_id = ? AND epoch = ? AND hidden = 0 AND root = 1 AND kind = 'message' AND message_role IN ('user', 'assistant')"
const CONTEXT_CLEAR_FLOOR_SQL =
  'SELECT MAX(sequence) AS sequence FROM journal_items WHERE session_id = ? AND epoch = ? AND hidden = 0 AND context_clear = 1'

export type OrcaJournalReadArgs = {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  onSnapshot?: (durationMs: number) => void
  isCancelled?: () => boolean
}

type OrcaJournalHeader = {
  provider: AiVaultSession['agent']
  epoch: string
  headerLastSequence: number
  cwd: string | null
  model: string | null
  conversationName: string | null
  createdAt: number
  mtimeMs: number
  nativeId: string
}

function latestContextClearSequence(
  db: SyncDatabase,
  sessionId: string,
  epoch: string
): number | null {
  const seq = asRecord(db.prepare(CONTEXT_CLEAR_FLOOR_SQL).get(sessionId, epoch))?.sequence
  return typeof seq === 'number' ? seq : null
}

function decodedTextParts(message: DecodedSessionMessage): string[] {
  return message.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
}

function readOrcaJournalHeader(
  db: SyncDatabase,
  args: Omit<OrcaJournalReadArgs, 'dbPath' | 'platform' | 'fullFirstUserPrompt'>
): OrcaJournalHeader | null {
  if (
    !tableExists(db, 'agent_session_records') ||
    !tableExists(db, 'journal_chat_state') ||
    !tableExists(db, 'journal_items')
  ) {
    return null
  }
  const hasMeta = tableExists(db, 'agent_session_store_meta')
  const forgottenFilter = hasMeta
    ? "AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta AS m WHERE m.key = 'journal.forgotten-chat:' || r.session_id)"
    : ''
  const header = asRecord(
    timedSqliteStatement(args.onSnapshot, () =>
      db
        .prepare(
          `SELECT r.record_json, r.adopted_native_id, c.epoch, c.last_sequence, c.last_activity_at
           FROM agent_session_records AS r
           JOIN journal_chat_state AS c ON c.session_id = r.session_id
           WHERE r.session_id = ? AND c.epoch IS NOT NULL ${forgottenFilter}`
        )
        .get(args.orcaSessionId)
    )
  )
  const recordJson = header ? extractString(header.record_json) : null
  const epoch = header ? extractString(header.epoch) : null
  if (!header || !recordJson || !epoch) {
    return null
  }
  let parsedRecord: Record<string, unknown> | null = null
  try {
    parsedRecord = asRecord(JSON.parse(recordJson))
  } catch {
    return null
  }
  const provider = parsedRecord ? extractString(parsedRecord.provider) : null
  if (!parsedRecord || !provider || !isAiVaultAgent(provider)) {
    return null
  }
  const location = asRecord(parsedRecord.location)
  const options = asRecord(parsedRecord.options)
  const createdAt = Number(parsedRecord.createdAt ?? 0)
  const updatedAt = Number(parsedRecord.updatedAt ?? 0)
  const lastActivity = Number(header.last_activity_at ?? 0)
  const mtimeMs = Math.max(
    Number.isFinite(lastActivity) ? lastActivity : 0,
    Number.isFinite(updatedAt) ? updatedAt : 0,
    Number.isFinite(createdAt) ? createdAt : 0
  )
  return {
    provider,
    epoch,
    headerLastSequence: Math.max(0, Number(header.last_sequence ?? 0)),
    cwd: resolveOrcaJournalRecordCwd(
      extractString(parsedRecord.launchDirectory),
      location ? extractString(location.workspaceId) : null,
      location ? extractString(location.workspaceKind) : null,
      args.folderWorkspacePathsById,
      args.taskFolderRootsByWorkspaceId
    ),
    model: options ? extractString(options.model) : null,
    conversationName: extractString(parsedRecord.conversationName),
    createdAt,
    mtimeMs,
    nativeId: extractString(header.adopted_native_id) ?? args.orcaSessionId
  }
}

export type OrcaJournalVisibleMessages = {
  header: OrcaJournalHeader
  contextFloor: number | null
  floorClause: string
  floorParams: readonly number[]
  messageCount: number
}

/** Visible messages after the latest /clear; null when the chat has none. */
export function readOrcaJournalVisibleMessages(
  db: SyncDatabase,
  args: Omit<OrcaJournalReadArgs, 'dbPath' | 'platform' | 'fullFirstUserPrompt'>
): OrcaJournalVisibleMessages | null {
  if (args.isCancelled?.()) {
    return null
  }
  const header = readOrcaJournalHeader(db, args)
  if (!header || args.isCancelled?.()) {
    return null
  }
  const contextFloor = latestContextClearSequence(db, args.orcaSessionId, header.epoch)
  if (args.isCancelled?.()) {
    return null
  }
  const floorClause = contextFloor === null ? '' : ' AND sequence > ?'
  const floorParams: readonly number[] = contextFloor === null ? [] : [contextFloor]
  const countRow = asRecord(
    timedSqliteStatement(args.onSnapshot, () =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}${floorClause}`
        )
        .get(args.orcaSessionId, header.epoch, ...floorParams)
    )
  )
  const messageCount = Number(countRow?.n ?? 0)
  return messageCount > 0 ? { header, contextFloor, floorClause, floorParams, messageCount } : null
}

export function buildTailSeqColumn(hasTailTable: boolean): string {
  return hasTailTable
    ? `, CASE WHEN message_role = 'assistant' THEN (
         SELECT MAX(t.seq) FROM journal_text_tail t
         WHERE t.session_id = journal_items.session_id
           AND t.epoch = journal_items.epoch
           AND t.item_id = journal_items.item_id
       ) END AS tail_seq`
    : ''
}

export function buildRowDecoder(
  db: SyncDatabase,
  hasTailTable: boolean,
  orcaSessionId: string,
  epoch: string
): (row: Record<string, unknown> | null) => DecodedSessionMessage | null {
  return (row) => {
    if (!row) {
      return null
    }
    const normalized =
      hasTailTable && row.tail_seq === null && typeof row.item_id === 'string'
        ? { ...row, no_tail_id: row.item_id }
        : row
    const stored = decodeStoredJournalMessage(db, hasTailTable, orcaSessionId, epoch, normalized)
    return stored && withPersonsWordsOnly(stored)
  }
}

type PreviewMetadataArgs = {
  db: SyncDatabase
  orcaSessionId: string
  visible: OrcaJournalVisibleMessages
  projection: string
  fullFirstUserPrompt: boolean
  accumulator: ReturnType<typeof createAccumulator>
  decodeRow: (row: Record<string, unknown> | null) => DecodedSessionMessage | null
  onSnapshot?: (durationMs: number) => void
  isCancelled?: () => boolean
}

function* openingUserPrompts(args: PreviewMetadataArgs, clause: string): Generator<string[]> {
  if (args.isCancelled?.()) {
    return
  }
  const { header, floorParams } = args.visible
  const rows = timedSqliteStatement(args.onSnapshot, () =>
    args.db
      .prepare(
        `SELECT payload_json FROM journal_items
         WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
           AND kind = 'message' AND message_role = 'user'${clause}
         ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 5`
      )
      .all(args.orcaSessionId, header.epoch, ...floorParams)
  )
  for (const row of rows) {
    if (args.isCancelled?.()) {
      return
    }
    const decoded = args.decodeRow(asRecord(row))
    const parts = decoded ? decodedTextParts(decoded) : []
    if (parts.some((part) => part.trim())) {
      yield parts
    }
  }
}

export function populatePreviewMetadata(args: PreviewMetadataArgs): void {
  const { accumulator, decodeRow } = args
  const { header, contextFloor, floorClause, floorParams, messageCount } = args.visible
  if (messageCount > 0) {
    // /clear resets the visible conversation, but the original dispatch still owns the session.
    if (contextFloor !== null) {
      const [opening] = openingUserPrompts(args, ' AND sequence <= ?')
      if (opening) {
        recordSessionOpening(accumulator, opening.join('\n'))
      }
    }
    let promptCaptured = !args.fullFirstUserPrompt
    for (const parts of openingUserPrompts(args, floorClause)) {
      const joined = parts.join('\n')
      if (!promptCaptured) {
        const content = accumulator.agent === 'claude' ? parts : joined
        accumulator.firstUserPrompt = extractFullFirstUserPromptText(content, accumulator.agent)
        promptCaptured = accumulator.agent !== 'claude' || accumulator.firstUserPrompt != null
      }
      // A prompt whose text normalizes away (harness markup) must not end the title search.
      const task = recordSessionOpening(accumulator, joined)
      accumulator.title ??= task ?? normalizeTitleText(joined)
      if (accumulator.title && promptCaptured) {
        break
      }
    }
  }
  if (args.isCancelled?.()) {
    return
  }
  const tailRows = timedSqliteStatement(args.onSnapshot, () =>
    args.db
      .prepare(
        `SELECT ${args.projection} FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}${floorClause}
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`
      )
      .all(args.orcaSessionId, header.epoch, ...floorParams, PREVIEW_TURNS)
  )
  if (messageCount > tailRows.length) {
    accumulator.previewMessagesTruncated = true
  }
  for (const row of tailRows.toReversed()) {
    if (args.isCancelled?.()) {
      return
    }
    const decoded = decodeRow(asRecord(row))
    if (decoded) {
      addDecodedSessionMessage(accumulator, decoded, { seedFirstUserPrompt: false })
    }
  }
}

export function createJournalAccumulator(
  args: Pick<OrcaJournalReadArgs, 'dbPath' | 'orcaSessionId'>,
  header: OrcaJournalHeader
): ReturnType<typeof createAccumulator> {
  const accumulator = createAccumulator({
    agent: header.provider,
    file: {
      path: buildOrcaJournalSessionPath(args.dbPath, args.orcaSessionId),
      mtimeMs: header.mtimeMs,
      modifiedAt: new Date(header.mtimeMs).toISOString(),
      revision: header.headerLastSequence
    },
    sessionId: header.nativeId,
    messages: NO_TRANSCRIPT_MESSAGES
  })
  accumulator.cwd = header.cwd
  accumulator.model = header.model
  accumulator.title = header.conversationName ? normalizeTitleText(header.conversationName) : null
  updateTimeline(accumulator, timestampIso(header.createdAt))
  updateTimeline(accumulator, timestampIso(header.mtimeMs))
  return accumulator
}

export function parseOrcaJournalSqliteSession(args: OrcaJournalReadArgs): AiVaultSession | null {
  if (args.isCancelled?.() || !existsSync(args.dbPath)) {
    return null
  }
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      const visible = readOrcaJournalVisibleMessages(db, args)
      if (!visible || args.isCancelled?.()) {
        return null
      }
      const { header, messageCount } = visible
      const accumulator = createJournalAccumulator(args, header)
      accumulator.messageCount = messageCount
      const hasTailTable = tableExists(db, 'journal_text_tail')
      const projection = `item_id, payload_json${buildTailSeqColumn(hasTailTable)}`
      const decodeRow = buildRowDecoder(db, hasTailTable, args.orcaSessionId, header.epoch)
      populatePreviewMetadata({
        db,
        orcaSessionId: args.orcaSessionId,
        visible,
        projection,
        fullFirstUserPrompt: args.fullFirstUserPrompt === true,
        accumulator,
        decodeRow,
        onSnapshot: args.onSnapshot,
        isCancelled: args.isCancelled
      })
      if (args.isCancelled?.()) {
        return null
      }
      const session = finalizeSession(accumulator, args.platform)
      return session && { ...session, resumeCommand: '' }
    }
  })
}
