// Keep this Electron-free so both worker and main-process clients can import it.

import type { BrowserHistorySqliteFormat } from './browser-history-result'
import type { OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type { OpenCodePromptFailureQuery } from './opencode-prompt-failure-result'
import type { OpenCodeSharedStoreOp } from './readers/opencode-shared-store-ops'
import type { OpenCodeCapturedCredential } from '../managed-data-accounts/credential-capture'

export type OpenCodeSharedStoreReply =
  | { ok: true; rows: OpenCodeCapturedCredential[] | null }
  | { ok: false; error: string }

export function parseOpenCodeSharedStoreReply(v: unknown): OpenCodeSharedStoreReply | null {
  if (typeof v !== 'object' || v === null || !('ok' in v)) {
    return null
  }
  if (v.ok === true && 'rows' in v && (v.rows === null || Array.isArray(v.rows))) {
    return { ok: true, rows: v.rows }
  }
  if (v.ok === false && 'error' in v && typeof v.error === 'string') {
    return { ok: false, error: v.error }
  }
  return null
}

type CursorProfileRequest = {
  id: number
  kind: 'cursorProfile'
  dbPath: string
}

type OpenCodeBinderSessionsRequest = {
  id: number
  kind: 'openCodeBinderSessions'
  dbPath: string
  cursor: OpenCodeSessionCursor
}

type OpenCodePromptFailureRequest = OpenCodePromptFailureQuery & {
  id: number
  kind: 'openCodePromptFailure'
}

type OpenCodeGoCredentialRequest = {
  id: number
  kind: 'openCodeGoCredential'
  dbPath: string
  credentialIds?: readonly string[]
}

export type CodexStateThreadDescendant = {
  id: string
  rolloutPath: string | null
}

export type CodexStateThreadInfo =
  | {
      ok: true
      rolloutPath: string | null
      children: CodexStateThreadDescendant[]
    }
  | { ok: false; error: string }

function parseDescendant(v: unknown): CodexStateThreadDescendant | null {
  if (
    typeof v === 'object' &&
    v !== null &&
    'id' in v &&
    typeof v.id === 'string' &&
    'rolloutPath' in v &&
    (v.rolloutPath === null || typeof v.rolloutPath === 'string')
  ) {
    return { id: v.id, rolloutPath: v.rolloutPath }
  }
  return null
}

export function parseCodexStateThreadInfo(v: unknown): CodexStateThreadInfo | null {
  if (typeof v !== 'object' || v === null || !('ok' in v)) {
    return null
  }
  if (v.ok === false && 'error' in v && typeof v.error === 'string') {
    return { ok: false, error: v.error }
  }
  if (
    v.ok === true &&
    'rolloutPath' in v &&
    'children' in v &&
    (v.rolloutPath === null || typeof v.rolloutPath === 'string') &&
    Array.isArray(v.children)
  ) {
    const children: CodexStateThreadDescendant[] = []
    for (const item of v.children) {
      const parsed = parseDescendant(item)
      if (!parsed) {
        return null
      }
      children.push(parsed)
    }
    return { ok: true, rolloutPath: v.rolloutPath, children }
  }
  return null
}

export type CodexThreadGoalStatusRead = {
  status: string | null
}

export function parseCodexThreadGoalStatus(v: unknown): CodexThreadGoalStatusRead | null {
  if (
    typeof v === 'object' &&
    v !== null &&
    'status' in v &&
    (v.status === null || typeof v.status === 'string')
  ) {
    return { status: v.status }
  }
  return null
}

type CodexThreadGoalStatusRequest = {
  id: number
  kind: 'codexThreadGoalStatus'
  codexHomePath: string
  sqliteHomeEnv: string | null
  threadId: string
}

type CodexStateThreadInfoRequest = {
  id: number
  kind: 'codexStateThreadInfo'
  dbPath: string
  threadId: string
}

type CodexStateDbBackfillRequest = {
  id: number
  kind: 'codexStateDbBackfill'
  codexHomePath: string
  sqliteHomeEnv: string | null
  countSessions: boolean
}

type CodexStateDbIndexedThreadsRequest = {
  id: number
  kind: 'codexStateDbIndexedThreads'
  codexHomePath: string
  sqliteHomeEnv: string | null
  threadIds: readonly string[]
}

type BrowserHistoryRequest = {
  id: number
  kind: 'browserHistory'
  dbPath: string
  format: BrowserHistorySqliteFormat
}

type BrowserSiteCookieSourceRequest = {
  id: number
  kind: 'browserSiteCookieSource'
  site: string
  nowMs: number
}

type OpenCodeSharedStoreRequest = {
  id: number
  kind: 'openCodeSharedStore'
  payload: OpenCodeSharedStoreOp
}

export type ForeignSqliteReaderRequest =
  | CursorProfileRequest
  | OpenCodeBinderSessionsRequest
  | OpenCodePromptFailureRequest
  | OpenCodeGoCredentialRequest
  | CodexStateThreadInfoRequest
  | CodexThreadGoalStatusRequest
  | CodexStateDbBackfillRequest
  | CodexStateDbIndexedThreadsRequest
  | BrowserHistoryRequest
  | BrowserSiteCookieSourceRequest
  | OpenCodeSharedStoreRequest

export type ForeignSqliteReaderKind = ForeignSqliteReaderRequest['kind']

export type ForeignSqliteReaderResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
