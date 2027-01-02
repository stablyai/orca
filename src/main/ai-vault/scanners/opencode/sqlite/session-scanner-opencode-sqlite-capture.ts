import {
  OPENCODE_CAPTURE_RECORD_LIMIT,
  OPENCODE_CAPTURE_TEXT_LIMIT
} from './opencode-transcript-capture-limits'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { timestampIso } from '../../../parsing/session-scanner-accumulator'
import { asRecord } from '../../../parsing/session-record-fields'
import { withoutOtherChats } from '../../../parsing/session-scanner-text-normalization'
import { extractPartText, readOpenCodeSqliteSession } from './session-scanner-opencode-sqlite'
import { openCodeToolInput, openCodeToolOutcome } from '../session-scanner-opencode-tool-state'
import { readOpenCodeDatabase } from './session-scanner-opencode-sqlite-open'
import {
  canReadOpenCodeMessageParts,
  openCodeVisiblePartFilter
} from './session-scanner-opencode-sqlite-schema'
import type {
  TranscriptMessage,
  TranscriptMessageRole
} from '../../../transcripts/session-transcript-consumers'
import {
  toolCallContent,
  transcriptMessageFromText
} from '../../../transcripts/session-transcript-message-content'
import { zcodeVisibleMessageFilter } from '../../zcode/session-scanner-zcode-visibility'
import { zcodeTranscriptOrder } from '../../zcode/session-scanner-zcode-order'
import type SyncDatabase from '../../../../sqlite/sync-database'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'

// Capture shares session decoding with listing but selects the full transcript instead of the preview window.

const OPENCODE_CAPTURE_PART_TYPES = "('text','reasoning','tool')"

type CaptureRow = {
  messageId: string
  role: string | null
  partType: string
  partData: string
  messageTimeMs: number
}

// Column probes cannot validate row contents; skip unreadable rows without failing the session.
function toCaptureRow(value: unknown): CaptureRow | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const {
    message_id: messageId,
    role,
    part_type: partType,
    part_data: partData,
    message_time: messageTime
  } = record
  if (
    typeof messageId !== 'string' ||
    typeof partType !== 'string' ||
    typeof partData !== 'string' ||
    typeof messageTime !== 'number'
  ) {
    return null
  }
  return {
    messageId,
    role: typeof role === 'string' ? role : null,
    partType,
    partData,
    messageTimeMs: messageTime
  }
}

/** Combine a tool call and outcome from one part using the text format shared by other providers. */
function toolPartText(partData: string): { text: string; textTruncated: boolean } | null {
  const part = asRecord(parseJsonOrNull(partData))
  if (!part) {
    return null
  }
  const state = asRecord(part.state)
  const call = toolCallContent(part.tool, openCodeToolInput(state?.input))
  const lines = [call.text, openCodeToolOutcome(state)]
  const text = lines.filter((line) => line !== null).join('\n')
  return text.trim() ? { text, textTruncated: call.textTruncated } : null
}

type OpenCodeSqliteCapture = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
}

function captureRole(role: string | null): TranscriptMessageRole | null {
  return role === 'user' || role === 'assistant' ? role : null
}

function buildCaptureQuery(db: SyncDatabase, agent: 'opencode' | 'zcode'): string {
  return `SELECT m.id AS message_id,
                 json_extract(m.data, '$.role') AS role,
                 json_extract(p.data, '$.type') AS part_type,
                 p.data AS part_data,
                 m.time_created AS message_time
          FROM message m
          JOIN part p ON p.message_id = m.id
          WHERE m.session_id = ?
            ${zcodeVisibleMessageFilter(agent)}
            AND json_extract(m.data, '$.role') IN ('user','assistant')
            AND json_extract(p.data, '$.type') IN ${OPENCODE_CAPTURE_PART_TYPES}
            ${openCodeVisiblePartFilter()}
          ORDER BY ${zcodeTranscriptOrder(db, agent, 'message', 'm', 'ASC')},
                   ${zcodeTranscriptOrder(db, agent, 'part', 'p', 'ASC')}
          LIMIT ?`
}

/** Join each turn’s text/reasoning into one searchable message, followed by separate tool messages. */
function readOpenCodeSessionMessages(
  db: SyncDatabase,
  sessionId: string,
  agent: 'opencode' | 'zcode' = 'opencode'
): TranscriptMessage[] {
  const agentName = agent === 'zcode' ? 'ZCode' : 'OpenCode'
  if (!canReadOpenCodeMessageParts(db)) {
    // Empty success would advance the search cursor permanently; schema failures must remain retryable.
    throw new Error(
      `${agentName} session ${sessionId} uses an unreadable message-part schema; its transcript was not read.`
    )
  }
  const rows = db
    .prepare(buildCaptureQuery(db, agent))
    .all(sessionId, OPENCODE_CAPTURE_RECORD_LIMIT + 1)
  if (rows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
    throw new Error(
      `${agentName} session ${sessionId} holds more than ${OPENCODE_CAPTURE_RECORD_LIMIT} text parts; its transcript was not read.`
    )
  }

  const messages: TranscriptMessage[] = []
  let captured = 0
  let openMessageId: string | null = null
  let openWords: string[] = []
  let openTools: TranscriptMessage[] = []
  let openRole: TranscriptMessageRole | null = null
  let openTimestamp: string | null = null

  const keep = (message: TranscriptMessage): void => {
    captured += message.text.length
    if (captured > OPENCODE_CAPTURE_TEXT_LIMIT) {
      throw new Error(
        `${agentName} session ${sessionId} decodes to more than ${OPENCODE_CAPTURE_TEXT_LIMIT} characters; its transcript was not read.`
      )
    }
    messages.push(message)
  }

  // Match file-provider decoding order: turn text first, then tools.
  const flush = (): void => {
    const message =
      openRole && openWords.length > 0
        ? transcriptMessageFromText(openRole, openWords.join('\n'), openTimestamp)
        : null
    if (message) {
      keep(message)
    }
    for (const tool of openTools) {
      keep(tool)
    }
    openWords = []
    openTools = []
  }

  for (const value of rows) {
    const row = toCaptureRow(value)
    if (!row) {
      continue
    }
    if (row.messageId !== openMessageId) {
      flush()
      openMessageId = row.messageId
      openRole = captureRole(row.role)
      openTimestamp = timestampIso(row.messageTimeMs)
    }
    if (row.partType === 'tool') {
      const content = toolPartText(row.partData)
      const message = content
        ? transcriptMessageFromText('tool', content.text, openTimestamp, content.textTruncated)
        : null
      if (message) {
        openTools.push(message)
      }
      continue
    }
    const part = extractPartText(row.partData)
    const text = part && openRole === 'user' ? withoutOtherChats(part) : part
    if (text) {
      openWords.push(text)
    }
  }
  flush()
  return messages
}

/** Read session metadata and the full transcript through one database connection. */
export async function captureOpenCodeSqliteSession(args: {
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  agent?: 'opencode' | 'zcode'
}): Promise<OpenCodeSqliteCapture> {
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      const session = readOpenCodeSqliteSession({ db, ...args })
      return {
        session,
        messages: session ? readOpenCodeSessionMessages(db, args.sessionId, args.agent) : []
      }
    }
  })
}
