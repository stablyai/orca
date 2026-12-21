import type { ConversationMarkdownTurn } from '../../../shared/native-chat/transcript/conversation-markdown'
import { formatConversationMarkdown } from '../../../shared/native-chat/transcript/conversation-markdown'
import { columnExists } from '../../opencode-usage/schema-helpers'
import type SyncDatabase from '../../sqlite/sync-database'
import { withOpenCode2SessionParts } from '../../native-chat/transcript-history/opencode/opencode2-session-parts'
import { readOpenCodeDatabase } from '../scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import type { SqliteReaderAgent } from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import { parseDevinSqliteSession } from '../scanners/devin/session-scanner-devin-sqlite'
import { parseHermesSqliteSession } from '../scanners/hermes/session-scanner-hermes-sqlite'
import { zcodeTranscriptOrder } from '../scanners/zcode/session-scanner-zcode-order'
import { zcodeVisibleMessageFilter } from '../scanners/zcode/session-scanner-zcode-visibility'
import {
  decodeOpenCode2Message,
  parseOpenCode2MessageRow
} from '../scanners/opencode2/session-scanner-opencode2-message'
import { parseJsonObject } from '../parsing/session-json-object'
import {
  createMarkdownTurnSink,
  incompleteConversation,
  markdownTurn
} from './conversation-markdown-sink'

type Revert = { messageId: string; partId?: string }
function readRevert(db: SyncDatabase, table: 'session' | 'session_v2', id: string): Revert | null {
  const field = columnExists(db, table, 'revert') ? 'revert' : 'NULL'
  const row = db.prepare(`SELECT ${field} AS revert FROM ${table} WHERE id = ?`).get(id)
  if (!row) {
    incompleteConversation()
  }
  if (!row.revert) {
    return null
  }
  const revert = typeof row.revert === 'string' && parseJsonObject(row.revert)
  if (!revert || typeof revert.messageID !== 'string') {
    return incompleteConversation()
  }
  return {
    messageId: revert.messageID,
    ...(typeof revert.partID === 'string' ? { partId: revert.partID } : {})
  }
}

function openCodeTurns(
  db: SyncDatabase,
  id: string,
  agent: 'opencode' | 'zcode'
): ConversationMarkdownTurn[] {
  const revert = readRevert(db, 'session', id)
  const rows = db
    .prepare(`SELECT m.id AS message_id, p.id AS part_id, json_extract(m.data,'$.role') AS role,
    CASE WHEN json_extract(p.data,'$.type') = 'text' AND COALESCE(json_extract(p.data,'$.synthetic'), 0) = 0 AND COALESCE(json_extract(p.data,'$.ignored'), 0) = 0 THEN json_extract(p.data,'$.text') END AS text
    FROM message m LEFT JOIN part p ON p.message_id = m.id
    WHERE m.session_id = ? ${zcodeVisibleMessageFilter(agent)} ORDER BY ${zcodeTranscriptOrder(db, agent, 'message', 'm', 'ASC')}, ${zcodeTranscriptOrder(db, agent, 'part', 'p', 'ASC')}`)
    .iterate(id)
  const turns: ConversationMarkdownTurn[] = []
  let messageId: unknown
  let turn: ConversationMarkdownTurn | undefined
  for (const row of rows) {
    if (
      revert &&
      row.message_id === revert.messageId &&
      (!revert.partId || row.part_id === revert.partId)
    ) {
      return turns
    }
    if (row.message_id !== messageId) {
      // A saved partial-message revert must resolve inside that message.
      if (revert && messageId === revert.messageId) {
        return incompleteConversation()
      }
      messageId = row.message_id
      turn = undefined
    }
    if ((row.role !== 'user' && row.role !== 'assistant') || typeof row.text !== 'string') {
      continue
    }
    if (turn) {
      turn.text += `\n${row.text}`
    } else {
      turn = { role: row.role, text: row.text }
      turns.push(turn)
    }
  }
  if (revert) {
    incompleteConversation()
  }
  return turns
}

function openCode2Turns(db: SyncDatabase, id: string): ConversationMarkdownTurn[] {
  const revert = readRevert(db, 'session_v2', id)
  const rows = db
    .prepare(
      'SELECT id, type, data, time_created FROM session_message WHERE session_id = ? ORDER BY time_created, seq'
    )
    .iterate(id)
  const turns: ConversationMarkdownTurn[] = []
  for (const value of rows) {
    const row = parseOpenCode2MessageRow(value)
    if (revert?.messageId === row.id && !revert.partId) {
      return turns
    }
    const [message] = withOpenCode2SessionParts(db, id, [row])
    if (revert?.messageId === row.id && revert.partId) {
      const data = parseJsonObject(message.data)
      if (!Array.isArray(data?.content)) {
        return incompleteConversation()
      }
      const index = data.content.findIndex((part) => part?.id === revert.partId)
      if (index === -1) {
        return incompleteConversation()
      }
      message.data = JSON.stringify({ ...data, content: data.content.slice(0, index) })
    }
    if (row.type === 'user' || row.type === 'assistant') {
      const turn = markdownTurn(
        decodeOpenCode2Message(message.data, row.type, null, { includeTools: false })
      )
      if (turn) {
        turns.push(turn)
      }
    }
    if (revert?.messageId === row.id) {
      return turns
    }
  }
  if (revert) {
    incompleteConversation()
  }
  return turns
}

/** Runs in the store's reader worker, including inside WSL. */
export function readSqliteConversationMarkdown(args: {
  agent?: SqliteReaderAgent
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
}): string {
  const { agent, dbPath, sessionId } = args
  if (agent === 'devin' || agent === 'hermes') {
    const turns: ConversationMarkdownTurn[] = []
    const parse = agent === 'devin' ? parseDevinSqliteSession : parseHermesSqliteSession
    const session = parse({ ...args, messages: createMarkdownTurnSink(turns) })
    if (!session) {
      incompleteConversation()
    }
    return formatConversationMarkdown(turns)
  }
  return readOpenCodeDatabase({
    dbPath,
    read(db) {
      db.exec('BEGIN')
      return formatConversationMarkdown(
        agent === 'opencode2'
          ? openCode2Turns(db, sessionId)
          : openCodeTurns(db, sessionId, agent ?? 'opencode')
      )
    }
  })
}
