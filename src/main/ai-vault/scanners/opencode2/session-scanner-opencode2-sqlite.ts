import {
  captureWithTextBudget,
  OPENCODE_CAPTURE_RECORD_LIMIT
} from '../opencode/sqlite/opencode-transcript-capture-limits'
import { openOpenCodeDatabaseReadonly } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type {
  AiVaultSession,
  AiVaultSessionPreviewMessage
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline,
  timestampIso
} from '../../parsing/session-scanner-accumulator'
import {
  addDecodedSessionMessage,
  applyOrcaWorkerOpening
} from '../../parsing/session-scanner-messages'
import {
  normalizeFullFirstUserPromptText,
  shouldCaptureFullFirstUserPrompt
} from '../../prompts/session-scanner-first-user-prompt'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { asRecord } from '../../parsing/session-record-fields'
import {
  extractOpenCode2MessageText,
  decodeOpenCode2Message,
  parseOpenCode2MessageRow
} from './session-scanner-opencode2-message'
import type SyncDatabase from '../../../sqlite/sync-database'
import { columnExists, tableExists } from '../../../sqlite/sqlite-schema-probes'
import {
  sessionTokenTotal,
  type OpenCodeSessionTokens
} from '../../../opencode-usage/opencode-usage-row-queries'
import { withOpenCode2SessionParts } from '../../../native-chat/transcript-history/opencode/opencode2-session-parts'
import { OPENCODE_TRANSCRIPT_MAX_ROW_BYTES } from '../../../native-chat/transcript-history/opencode/transcript-opencode-part-blocks'
import type {
  TranscriptMessage,
  TranscriptMessageSink
} from '../../transcripts/session-transcript-consumers'

// V2 stores tagged message JSON in session_message rather than v1 part rows; schemas vary by release.

const OPENCODE2_SESSION_TABLE = 'session_v2'
const OPENCODE2_MESSAGE_TABLE = 'session_message'

const OPENCODE2_PREVIEW_LIMIT = 5
// Bound preview probes: a single inline message can contain large tool output.
const OPENCODE2_PREVIEW_MESSAGE_WINDOW = 100
// Capture rows looked up in session_part per query.
const CAPTURE_PART_BATCH = 100

type SessionRow = OpenCodeSessionTokens & {
  id: string
  title: string | null
  directory: string | null
  agent: string | null
  model: string | null
  cost: number
  message_count: number
  time_created: number
  time_updated: number
}

type PreviewRow = {
  id: string
  type: string | null
  data: string
  time_created: number
}

function openReadonlyDatabase(dbPath: string): SyncDatabase {
  return openOpenCodeDatabaseReadonly(dbPath)
}

function canReadOpenCode2Sessions(db: SyncDatabase): boolean {
  return (
    tableExists(db, OPENCODE2_SESSION_TABLE) &&
    columnExists(db, OPENCODE2_SESSION_TABLE, 'time_created') &&
    columnExists(db, OPENCODE2_SESSION_TABLE, 'time_updated')
  )
}

function sessionColumnSelect(db: SyncDatabase, columnName: string): string {
  return columnExists(db, OPENCODE2_SESSION_TABLE, columnName) ? `s.${columnName}` : 'NULL'
}

function sessionNumberColumnSelect(db: SyncDatabase, columnName: string): string {
  return columnExists(db, OPENCODE2_SESSION_TABLE, columnName) ? `s.${columnName}` : '0'
}

function canCountOpenCode2Messages(db: SyncDatabase): boolean {
  return (
    tableExists(db, OPENCODE2_MESSAGE_TABLE) &&
    columnExists(db, OPENCODE2_MESSAGE_TABLE, 'session_id') &&
    columnExists(db, OPENCODE2_MESSAGE_TABLE, 'type')
  )
}

function buildSessionQuery(db: SyncDatabase): string {
  const messageCountSubquery = canCountOpenCode2Messages(db)
    ? `(SELECT COUNT(*) FROM ${OPENCODE2_MESSAGE_TABLE} m
        WHERE m.session_id = s.id
          AND m.type IN ('user','assistant'))`
    : '0'
  return `SELECT s.id,
                 ${sessionColumnSelect(db, 'title')} AS title,
                 ${sessionColumnSelect(db, 'directory')} AS directory,
                 ${sessionColumnSelect(db, 'agent')} AS agent,
                 ${sessionColumnSelect(db, 'model')} AS model,
                 ${sessionNumberColumnSelect(db, 'tokens_input')} AS tokens_input,
                 ${sessionNumberColumnSelect(db, 'tokens_output')} AS tokens_output,
                 ${sessionNumberColumnSelect(db, 'tokens_reasoning')} AS tokens_reasoning,
                 ${sessionNumberColumnSelect(db, 'tokens_cache_read')} AS tokens_cache_read,
                 ${sessionNumberColumnSelect(db, 'tokens_cache_write')} AS tokens_cache_write,
                 ${sessionNumberColumnSelect(db, 'cost')} AS cost,
                 ${messageCountSubquery} AS message_count,
                 s.time_created,
                 s.time_updated
          FROM ${OPENCODE2_SESSION_TABLE} s
          WHERE s.id = ?
          LIMIT 1`
}

// Model refs may be a bare ID or JSON containing id/providerID, depending on the writer version.
function extractModelId(modelText: string | null): string | null {
  if (!modelText) {
    return null
  }
  const trimmed = modelText.trim()
  if (!trimmed) {
    return null
  }
  if (!trimmed.startsWith('{')) {
    return trimmed
  }
  try {
    const record = asRecord(JSON.parse(trimmed))
    if (typeof record?.id === 'string' && record.id.trim()) {
      return record.id
    }
    if (typeof record?.modelID === 'string' && record.modelID.trim()) {
      return record.modelID
    }
  } catch {
    return null
  }
  return null
}

function mapPreviewRole(type: string | null): AiVaultSessionPreviewMessage['role'] {
  if (type === 'user' || type === 'assistant' || type === 'system' || type === 'tool') {
    return type
  }
  return 'unknown'
}

function readOpeningUserPromptFromDb(db: SyncDatabase, sessionId: string): string | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The query projects the guarded data column capped by row byte limit.
    const rows = db
      .prepare(
        `SELECT CASE WHEN length(CAST(data AS BLOB)) <= ${OPENCODE_TRANSCRIPT_MAX_ROW_BYTES} THEN data ELSE NULL END AS data
         FROM ${OPENCODE2_MESSAGE_TABLE}
         WHERE session_id = ?
           AND type = 'user'
         ORDER BY time_created ASC, seq ASC
         LIMIT 5`
      )
      .all(sessionId) as { data: string | null }[]
    for (const row of rows) {
      const text = row.data ? extractOpenCode2MessageText(row.data) : null
      if (text?.trim()) {
        return text
      }
    }
    return null
  } catch {
    return null
  }
}

function readFirstUserPromptFromDb(db: SyncDatabase, sessionId: string): string | null {
  if (!canReadOpenCode2Messages(db)) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The query projects the declared data column from the guarded OpenCode 2 table.
    const rows = db
      .prepare(
        `SELECT data FROM ${OPENCODE2_MESSAGE_TABLE}
         WHERE session_id = ?
           AND type = 'user'
         ORDER BY time_created ASC, seq ASC
         LIMIT 1`
      )
      .all(sessionId) as { data: string }[]
    const text = rows[0] ? extractOpenCode2MessageText(rows[0].data) : null
    return text ? normalizeFullFirstUserPromptText(text) : null
  } catch {
    return null
  }
}

function buildPreviewQuery(db: SyncDatabase): string | null {
  if (!canReadOpenCode2Messages(db)) {
    return null
  }
  return `SELECT id, type, data, time_created FROM ${OPENCODE2_MESSAGE_TABLE}
          WHERE session_id = ?
            AND type IN ('user','assistant')
          ORDER BY time_created DESC, seq DESC
          LIMIT ${OPENCODE2_PREVIEW_MESSAGE_WINDOW}`
}

/** Newest messages with text, up to one past the preview limit. A step that only calls tools is its own message. */
function readPreviewRows(db: SyncDatabase, sessionId: string, previewSql: string): PreviewRow[] {
  const previewRows: PreviewRow[] = []
  for (const value of db.prepare(previewSql).iterate(sessionId)) {
    const message = parseOpenCode2MessageRow(value)
    for (const row of withOpenCode2SessionParts(db, sessionId, [message])) {
      if (extractOpenCode2MessageText(row.data)?.trim()) {
        previewRows.push(row)
      }
    }
    if (previewRows.length > OPENCODE2_PREVIEW_LIMIT) {
      break
    }
  }
  return previewRows
}

function canReadOpenCode2Messages(db: SyncDatabase): boolean {
  return (
    canCountOpenCode2Messages(db) &&
    ['id', 'data', 'time_created', 'seq'].every((column) =>
      columnExists(db, OPENCODE2_MESSAGE_TABLE, column)
    )
  )
}

function* readCaptureRows(db: SyncDatabase, sessionId: string): Generator<PreviewRow> {
  if (!canReadOpenCode2Messages(db)) {
    throw new Error('OpenCode 2 transcript schema is unreadable')
  }
  const rows = db
    .prepare(`SELECT id, type, time_created,
    CASE WHEN length(CAST(data AS BLOB)) <= ${OPENCODE_TRANSCRIPT_MAX_ROW_BYTES} THEN data ELSE NULL END AS data
    FROM session_message WHERE session_id = ? AND type IN ('user','assistant','tool') ORDER BY time_created, seq`)
    .iterate(sessionId)
  let count = 0
  let batch: PreviewRow[] = []
  for (const value of rows) {
    if (++count > OPENCODE_CAPTURE_RECORD_LIMIT) {
      throw new Error('OpenCode 2 transcript exceeds capture limits; no partial read was published')
    }
    // An oversized 2.3 message (parts inline) is left out, as one whose session_part rows outgrow the cap.
    if (asRecord(value)?.data !== null) {
      batch.push(parseOpenCode2MessageRow(value))
    }
    if (batch.length === CAPTURE_PART_BATCH) {
      yield* withCappedSessionParts(db, sessionId, batch)
      batch = []
    }
  }
  yield* withCappedSessionParts(db, sessionId, batch)
}

// Same per-message cap as transcript pages, so one batch can't load unbounded data before the capture budget counts it.
function withCappedSessionParts(
  db: SyncDatabase,
  sessionId: string,
  batch: PreviewRow[]
): PreviewRow[] {
  return withOpenCode2SessionParts(db, sessionId, batch, OPENCODE_TRANSCRIPT_MAX_ROW_BYTES).filter(
    (row) => typeof row.data === 'string'
  )
}

/** Read v2 metadata and previews; absent required session schema returns null, while database errors propagate. */
export async function parseOpenCode2SqliteSession(args: {
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const { dbPath, sessionId, platform } = args
  let db: SyncDatabase | null = null
  try {
    db = openReadonlyDatabase(dbPath)
    if (!canReadOpenCode2Sessions(db)) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Runtime validation or the local test fixture establishes the asserted shape.
    const row = db.prepare(buildSessionQuery(db)).get(sessionId) as SessionRow | undefined
    if (!row || row.id !== sessionId) {
      return null
    }

    const mtimeMs =
      typeof row.time_updated === 'number' && row.time_updated > 0
        ? row.time_updated
        : row.time_created
    const accumulator = createAccumulator({
      agent: 'opencode2',
      file: {
        path: dbPath,
        mtimeMs,
        modifiedAt: new Date(mtimeMs).toISOString()
      },
      sessionId,
      messages: args.messages
    })
    accumulator.title = normalizeTitleText(row.title ?? '')
    accumulator.cwd = row.directory
    accumulator.model = extractModelId(row.model)
    accumulator.totalTokens = sessionTokenTotal(row)
    accumulator.messageCount = row.message_count ?? 0
    updateTimeline(accumulator, row.time_created)
    updateTimeline(accumulator, row.time_updated)

    const previewSql = buildPreviewQuery(db)
    let openingUserPrompt: string | null = null
    if (args.messages?.active || previewSql) {
      const probedRows =
        previewSql && !args.messages?.active ? readPreviewRows(db, sessionId, previewSql) : []
      if (
        probedRows.length > OPENCODE2_PREVIEW_LIMIT ||
        (!args.messages?.active && accumulator.messageCount > OPENCODE2_PREVIEW_MESSAGE_WINDOW)
      ) {
        accumulator.previewMessagesTruncated = true
      }
      const previewRows = args.messages?.active
        ? readCaptureRows(db, sessionId)
        : probedRows.slice(0, OPENCODE2_PREVIEW_LIMIT).toReversed()
      for (const previewRow of previewRows) {
        const role = mapPreviewRole(previewRow.type)
        const decoded = decodeOpenCode2Message(
          previewRow.data,
          role,
          timestampIso(previewRow.time_created),
          {
            includeTools: accumulator.messages.active
          }
        )
        if (
          !accumulator.previewMessagesTruncated &&
          role === 'user' &&
          openingUserPrompt === null
        ) {
          const text = decoded.blocks
            .flatMap((block) => (block.kind === 'text' ? [block.text] : []))
            .join('\n')
          if (text.trim()) {
            openingUserPrompt = text
          }
        }
        addDecodedSessionMessage(accumulator, decoded, { seedFirstUserPrompt: false })
      }
    }

    if (shouldCaptureFullFirstUserPrompt()) {
      accumulator.firstUserPrompt = readFirstUserPromptFromDb(db, sessionId)
    }
    openingUserPrompt ??=
      accumulator.firstUserPrompt ??
      (accumulator.previewMessagesTruncated ? readOpeningUserPromptFromDb(db, sessionId) : null)
    if (openingUserPrompt) {
      applyOrcaWorkerOpening(accumulator, openingUserPrompt)
    }

    return finalizeSession(accumulator, platform)
  } finally {
    db?.close()
  }
}

export async function captureOpenCode2SqliteSession(args: {
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
}): Promise<{ session: AiVaultSession | null; messages: TranscriptMessage[] }> {
  const { result, messages } = captureWithTextBudget('OpenCode 2', (sink) =>
    parseOpenCode2SqliteSession({ ...args, messages: sink })
  )
  return { session: await result, messages }
}
