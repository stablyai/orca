import { isPlainRecord } from '#shared/validation/plain-record'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import { readOpenCodeDatabase } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { columnExists, tableExists } from '../../opencode-usage/schema-helpers'
import {
  parseOpenCodePromptFailure,
  type OpenCodePromptFailureQuery,
  type OpenCodePromptFailureResult
} from '../opencode-prompt-failure-result'

type RawFailureRow = {
  inputId: string
  type: string
  message: string
  status: number | null
  createdAt: number
  retryAfterMs: number | null
  response: string | null
}

function parseFailureRow(raw: unknown): RawFailureRow | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const { inputId, type, message, status, createdAt, retryAfterMs, response } = raw
  if (
    typeof inputId !== 'string' ||
    typeof type !== 'string' ||
    typeof message !== 'string' ||
    (status !== null && (typeof status !== 'number' || !Number.isFinite(status))) ||
    typeof createdAt !== 'number' ||
    !Number.isSafeInteger(createdAt) ||
    (response !== null && typeof response !== 'string')
  ) {
    return null
  }
  const safeRetryAfterMs =
    typeof retryAfterMs === 'number' && Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0
      ? retryAfterMs
      : null
  return { inputId, type, message, status, createdAt, retryAfterMs: safeRetryAfterMs, response }
}

function parseResponseError(raw: unknown): { type: string; message?: string } | undefined {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.error)) {
    return undefined
  }
  const { type, message } = raw.error
  if (typeof type !== 'string' || type.length > 128) {
    return undefined
  }
  if (message !== undefined && (typeof message !== 'string' || message.length > 4096)) {
    return undefined
  }
  return message === undefined ? { type } : { type, message }
}

export function readOpenCodePromptFailure(
  query: OpenCodePromptFailureQuery
): OpenCodePromptFailureResult {
  return readOpenCodeDatabase({
    dbPath: query.dbPath,
    read: (db) => {
      const table = 'session_message'
      if (
        !tableExists(db, table) ||
        !['id', 'session_id', 'seq', 'type', 'data', 'time_created'].every((column) =>
          columnExists(db, table, column)
        )
      ) {
        return { failure: null }
      }
      // Require fresh input before the latest outcome; never borrow an earlier turn's failure.
      const row: unknown = db
        .prepare(
          `WITH input AS (
            SELECT id AS inputId, seq AS input_seq, time_created AS input_created FROM session_message
            WHERE session_id = ? AND type = 'user' ORDER BY seq DESC LIMIT 1
          ), outcome AS (
            SELECT seq, data, time_created FROM session_message
            WHERE session_id = ? AND type IN ('assistant', 'idle')
            ORDER BY seq DESC LIMIT 1
          ) SELECT
            inputId,
            CASE WHEN json_valid(data) THEN substr(json_extract(data, '$.error.type'), 1, 128) END AS type,
            CASE WHEN json_valid(data) THEN substr(json_extract(data, '$.error.message'), 1, 4096) END AS message,
            CASE WHEN json_valid(data) THEN json_extract(data, '$.error.status') END AS status,
            time_created AS createdAt,
            CASE WHEN json_valid(data) THEN json_extract(data, '$.error.retryAfterMs') END AS retryAfterMs,
            CASE WHEN json_valid(data) THEN substr(json_extract(data, '$.error.response.body'), 1, 16384) END AS response
          FROM outcome, input
          WHERE input_seq < seq AND input_created >= ? AND input_created <= ?
            AND time_created >= ? AND time_created <= ?`
        )
        .get(
          query.sessionId,
          query.sessionId,
          query.startedAt,
          query.failedAt,
          query.startedAt,
          query.failedAt
        )
      const parsed = parseFailureRow(row)
      if (!parsed) {
        return { failure: null }
      }
      let responseError: { type: string; message?: string } | undefined
      if (parsed.response) {
        try {
          responseError = parseResponseError(JSON.parse(parsed.response))
        } catch {
          // An invalid response body does not invalidate the native error itself.
        }
      }
      const failure = parseOpenCodePromptFailure({
        inputId: parsed.inputId,
        type: parsed.type,
        message: parsed.message,
        ...(parsed.status === null ? {} : { status: parsed.status }),
        ...(parsed.retryAfterMs === null
          ? {}
          : {
              resetsAt: usageLimitResetsAt(parsed.createdAt + parsed.retryAfterMs, query.failedAt)
            }),
        ...(responseError
          ? { responseType: responseError.type, responseMessage: responseError.message }
          : {})
      })
      return { failure }
    }
  })
}
