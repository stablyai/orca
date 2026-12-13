// Keep this Electron-free so both worker and main-process clients can import it.

import type { OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type { OpenCodePromptFailureQuery } from './opencode-prompt-failure-result'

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
}

type CodaTranscriptFullRequest = {
  id: number
  kind: 'codaTranscriptFull'
  dbPath: string
  sessionId: string
}

type CodaTranscriptTailRequest = {
  id: number
  kind: 'codaTranscriptTail'
  dbPath: string
  sessionId: string
  limit: number
}

type CodaSessionTitleUpdateRequest = {
  id: number
  kind: 'codaSessionTitleUpdate'
  dbPath: string
  sessionId: string
  title: string
}

export type ForeignSqliteReaderRequest =
  | CursorProfileRequest
  | OpenCodeBinderSessionsRequest
  | OpenCodePromptFailureRequest
  | OpenCodeGoCredentialRequest
  | CodaTranscriptFullRequest
  | CodaTranscriptTailRequest
  | CodaSessionTitleUpdateRequest

export type ForeignSqliteReaderKind = ForeignSqliteReaderRequest['kind']

export type ForeignSqliteReaderResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
