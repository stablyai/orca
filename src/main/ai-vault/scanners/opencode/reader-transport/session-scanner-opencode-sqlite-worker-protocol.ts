import type { HermesChatTranscriptPage } from '../../../../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import type {
  OpenCodeTranscriptPage,
  OpenCodeTranscriptSignal
} from '../../../../native-chat/transcript-history/opencode/transcript-opencode-sqlite-query'
import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { SqliteSessionAgent } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type {
  ConversationReferencePage,
  ConversationReferenceRead
} from '#shared/conversation-reference'
import type { SessionFileCandidate } from '../../../session-scanner-types'
import type { TranscriptMessage } from '../../../transcripts/session-transcript-consumers'

/** Session stores the reader serves besides OpenCode 1; absent means OpenCode 1. */
export type SqliteReaderAgent = Exclude<SqliteSessionAgent, 'opencode'>

export type OpenCodeSqliteListRequest = {
  id: number
  kind: 'list'
  dbPaths: readonly string[]
  limit: number | null
  agent?: SqliteReaderAgent
  /** Lists only sessions whose directory is in scope (Hermes: the newest plus those in scope); an older reader ignores it and lists unfiltered. */
  scopePaths?: readonly string[]
}

export type OpenCodeSqliteParseRequest = {
  id: number
  kind: 'parse'
  fullFirstUserPrompt?: boolean
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  agent?: SqliteReaderAgent
}

// Separate capture requests keep full-transcript response types distinct from preview-only parses.
export type OpenCodeSqliteCaptureRequest = {
  id: number
  kind: 'capture'
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  agent?: SqliteReaderAgent
}

// Reference reads paginate inside the worker/WSL reader so full-text payloads stay well under the 32 MiB frame cap.
export type OpenCodeSqliteReferencePageRequest = {
  id: number
  kind: 'reference-page'
  dbPath: string
  sessionId: string
  platform: NodeJS.Platform
  agent?: SqliteReaderAgent
  referenceId: string
  version: string
  request: ConversationReferenceRead
}

export type OpenCodeNativeChatReadRequest = {
  id: number
  /** `hermes-history`: a Hermes conversation as chat messages, for a chat that takes it over;
   *  `hermes-exists`: whether the store holds the session. */
  kind: 'native-page' | 'native-signal' | 'hermes-history' | 'hermes-exists'
  dbPath: string
  sessionId: string
  limit?: number
  beforeMessageRowId?: number
  /** When true on `hermes-history`, reads one page of up to `limit` messages, with folded row-ID
   *  aliases for overlap matching. */
  includeAliases?: boolean
  /** The `nextCursor` of the page before: continues with the rows older than it. */
  olderThan?: string
  /** When 'zcode', reads apply ZCode's hidden-transcript filter. */
  agent?: 'zcode'
}

export type OpenCodeForkCoverageRequest = {
  id: number
  kind: 'fork-coverage'
  sourceSessionId: string
  dbPath: string
  sessionId: string
}

export type OpenCodeStoredSessionIdsRequest = {
  id: number
  kind: 'stored-session-ids'
  dbPath: string
  sessionIds: readonly string[]
}

export type AntigravitySummaryWorkspacesRequest = {
  id: number
  kind: 'antigravity-summary-workspaces'
  dbPath: string
  conversationIds: readonly string[]
}

export type AntigravitySummaryWorkspacesCloseRequest = {
  id: number
  kind: 'antigravity-summary-workspaces-close'
  dbPath: string
}

export type AntigravitySummaryTitlesRequest = {
  id: number
  kind: 'antigravity-summary-titles'
  dbPath: string
  conversationIds: readonly string[]
}

export type OpenCodeNativeChatReadValue =
  | OpenCodeTranscriptPage
  | OpenCodeTranscriptSignal
  | NativeChatMessage[]
  | HermesChatTranscriptPage
  | { exists: boolean }
  | null

export type OpenCodeSqliteWorkerRequest = (
  | OpenCodeSqliteListRequest
  | OpenCodeSqliteParseRequest
  | OpenCodeSqliteCaptureRequest
  | OpenCodeSqliteReferencePageRequest
  | OpenCodeNativeChatReadRequest
  | OpenCodeForkCoverageRequest
  | OpenCodeStoredSessionIdsRequest
  | AntigravitySummaryWorkspacesRequest
  | AntigravitySummaryWorkspacesCloseRequest
  | AntigravitySummaryTitlesRequest
) & { timeoutMs?: number }

export type OpenCodeSqliteListValue = {
  candidates: SessionFileCandidate[]
  issues: AiVaultScanIssue[]
}

export type OpenCodeSqliteCaptureValue = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
  incomplete?: true
}

export type OpenCodeSqliteReferencePageValue = {
  session: AiVaultSession | null
  page: Omit<ConversationReferencePage, 'reference'>
}

export type OpenCodeSqliteWorkerResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
