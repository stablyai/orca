import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildOpenCodeSqliteCandidatePath } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { extractString } from '../../../../shared/text/trimmed-string'
import type {
  TranscriptMessage,
  TranscriptMessageSink
} from '../../transcripts/session-transcript-consumers'
import type { SessionFileCandidate } from '../../session-scanner-types'

import {
  captureWithTextBudget,
  OPENCODE_CAPTURE_RECORD_LIMIT
} from '../opencode/sqlite/opencode-transcript-capture-limits'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import { scopedSessionRows } from '../session-scanner-sqlite-scope-rows'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
import { readCodaFirstUserPrompt } from './session-scanner-coda-first-prompt'
import {
  codaRowText,
  readCodaRows,
  toCodaMessageRow,
  type CodaMessageRow
} from './session-scanner-coda-rows'

const PREVIEW_ROLE_BY_MESSAGE_ROLE: Record<string, 'user' | 'assistant' | 'tool' | 'unknown'> = {
  user: 'user',
  assistant: 'assistant',
  tool: 'tool'
}

/** Internal display roles and scheduled runs must not seed conversation counts, titles or previews. */
export function isInjectedContextText(text: string): boolean {
  return (
    text.startsWith('[Scheduled task]') ||
    text.startsWith('<system-reminder>') ||
    text.trimStart().startsWith('<system-reminder>')
  )
}

type CodaSessionRow = {
  id: string
  title: string | null
  directory: string | null
  model: string | null
  createdMs: number
  updatedMs: number
  messageCount: number
  revision: number
}

function toSessionRow(row: Record<string, unknown>): CodaSessionRow | null {
  const id = extractString(row.id)
  if (!id) {
    return null
  }
  const createdMs = typeof row.created_at === 'number' ? row.created_at : 0
  const updatedMs = typeof row.updated_at === 'number' ? row.updated_at : createdMs
  return {
    id,
    title: extractString(row.title),
    directory: extractString(row.project_dir),
    model: extractString(row.model),
    createdMs,
    updatedMs,
    messageCount: typeof row.message_count === 'number' ? row.message_count : 0,
    revision: typeof row.revision === 'number' ? row.revision : 0
  }
}

/** Newest `limit` sessions, plus with `scopePaths` the newest `limit` in scope, newest first;
 *  never reads message bodies. */
export function listCodaSqliteSessions(args: {
  dbPaths: readonly string[]
  limit: number
  issues: AiVaultScanIssue[]
  scopePaths?: readonly string[]
}): SessionFileCandidate[] {
  const candidates: SessionFileCandidate[] = []
  for (const dbPath of args.dbPaths) {
    try {
      const rows = readOpenCodeDatabase({
        dbPath,
        read: (db) => {
          const scoped = Boolean(args.scopePaths?.length)
          const rows = db
            .prepare(
              `SELECT s.id, s.title, s.project_dir, s.model, s.created_at, s.updated_at,
                      COUNT(m.id) AS message_count,
                      COALESCE(MAX(m.application_position), 0) AS revision
               FROM sessions s LEFT JOIN messages m ON m.session_id = s.id
               GROUP BY s.id
               ORDER BY COALESCE(s.updated_at, s.created_at) DESC`
            )
            .all()
          const narrowed: CodaSessionRow[] = []
          for (const row of rows) {
            const record = asRecord(row)
            const sessionRow = record ? toSessionRow(record) : null
            if (sessionRow && sessionRow.messageCount > 0) {
              narrowed.push(sessionRow)
            }
          }
          return scoped
            ? scopedSessionRows(narrowed, args.scopePaths!, args.limit, dbPath)
            : narrowed
        }
      })
      for (const row of rows.slice(0, Number.isFinite(args.limit) ? args.limit : undefined)) {
        const mtimeMs = Math.max(row.updatedMs, row.createdMs)
        candidates.push({
          agent: 'coda',
          file: {
            path: buildOpenCodeSqliteCandidatePath(dbPath, row.id),
            mtimeMs,
            modifiedAt: new Date(mtimeMs).toISOString(),
            revision: row.revision
          },
          codexHome: null
        })
      }
    } catch (error) {
      args.issues.push(openCodeDatabaseScanIssue(dbPath, error, 'coda'))
    }
  }
  return candidates.sort((left, right) => right.file.mtimeMs - left.file.mtimeMs)
}

function consumeCodaRow(
  accumulator: ReturnType<typeof createAccumulator>,
  row: CodaMessageRow
): void {
  const role = PREVIEW_ROLE_BY_MESSAGE_ROLE[row.role] ?? 'unknown'
  const text = codaRowText(row.role, row.content)
  if (isInjectedContextText(text)) {
    return
  }
  updateTimeline(accumulator, row.created_at)
  if (role === 'user') {
    const titleCandidate = normalizeTitleText(text)
    if (titleCandidate) {
      accumulator.title ??= titleCandidate
    }
  }
  accumulator.messageCount++
  addSessionContent(accumulator, role, text, row.created_at)
}

/** Reads one session's metadata and preview; with an active sink, its whole display transcript. */
export function parseCodaSqliteSession(args: {
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  messages?: TranscriptMessageSink
}): AiVaultSession | null {
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      const sessionRow = asRecord(
        db
          .prepare(
            'SELECT id, title, project_dir, model, created_at, updated_at FROM sessions WHERE id = ?'
          )
          .get(args.sessionId)
      )
      if (!sessionRow) {
        return null
      }
      const includeTools = Boolean(args.messages?.active)
      // The count must match consumeCodaRow's exclusions, so injected rows are filtered in JS
      // (codaRowText's JSON block parsing cannot be expressed in SQL). A cursor keeps the
      // bodies out of memory: only one row is materialized at a time.
      let totalMessages = 0
      for (const row of db
        .prepare(
          `SELECT id, role, content FROM messages
           WHERE session_id = ? AND role IN ('user', 'assistant')`
        )
        .iterate(args.sessionId)) {
        const record = asRecord(row)
        const messageRow = record ? toCodaMessageRow(record) : null
        if (
          messageRow &&
          !isInjectedContextText(codaRowText(messageRow.role, messageRow.content))
        ) {
          totalMessages++
        }
      }
      const totalRowsRow = asRecord(
        db
          .prepare('SELECT COUNT(*) AS total FROM messages WHERE session_id = ?')
          .get(args.sessionId)
      )
      const totalRows =
        totalRowsRow && typeof totalRowsRow.total === 'number' ? totalRowsRow.total : 0
      const rows = includeTools
        ? readCodaRows(
            db,
            `SELECT id, role, content, created_at, application_position
             FROM messages WHERE session_id = ? ORDER BY application_position ASC, created_at ASC
             LIMIT ?`,
            [args.sessionId, OPENCODE_CAPTURE_RECORD_LIMIT + 1]
          )
        : readCodaRows(
            db,
            `SELECT id, role, content, created_at, application_position
             FROM messages WHERE session_id = ?
             ORDER BY application_position DESC, created_at DESC
             LIMIT 12`,
            [args.sessionId]
          )
      if (includeTools && rows.length > OPENCODE_CAPTURE_RECORD_LIMIT) {
        throw new Error('Coda transcript exceeds capture limits; no partial read was published')
      }
      const shown = includeTools ? rows : rows.toReversed()
      const accumulator = createAccumulator({
        agent: 'coda',
        file: {
          path: buildOpenCodeSqliteCandidatePath(args.dbPath, args.sessionId),
          mtimeMs: Math.max(
            typeof sessionRow.updated_at === 'number' ? sessionRow.updated_at : 0,
            typeof sessionRow.created_at === 'number' ? sessionRow.created_at : 0
          ),
          modifiedAt: new Date(
            Math.max(
              typeof sessionRow.updated_at === 'number' ? sessionRow.updated_at : 0,
              typeof sessionRow.created_at === 'number' ? sessionRow.created_at : 0
            )
          ).toISOString()
        },
        sessionId: args.sessionId,
        messages: args.messages
      })
      accumulator.title = normalizeTitleText(extractString(sessionRow.title) ?? '') || null
      // A titleless session falls back to its opening prompt, which the preview window may not contain.
      const openingPrompt = readCodaFirstUserPrompt(db, args.sessionId)
      accumulator.title ??= normalizeTitleText(openingPrompt ?? '') || null
      if (shouldCaptureFullFirstUserPrompt()) {
        accumulator.firstUserPrompt = openingPrompt
      }
      accumulator.cwd = extractString(sessionRow.project_dir)
      accumulator.model = extractString(sessionRow.model)
      updateTimeline(accumulator, sessionRow.created_at)
      updateTimeline(accumulator, sessionRow.updated_at)
      for (const row of shown) {
        consumeCodaRow(accumulator, row)
      }
      accumulator.messageCount = totalMessages
      // Truncation compares the same population the preview query selected (all roles),
      // not the filtered user/assistant count used for messageCount.
      if (!includeTools && totalRows > shown.length) {
        accumulator.previewMessagesTruncated = true
      }
      return finalizeSession(accumulator, args.platform)
    }
  })
}

export function captureCodaSqliteSession(args: {
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
}): { session: AiVaultSession | null; messages: TranscriptMessage[] } {
  const { result, messages } = captureWithTextBudget('Coda', (sink) =>
    parseCodaSqliteSession({ ...args, messages: sink })
  )
  return { session: result, messages }
}
