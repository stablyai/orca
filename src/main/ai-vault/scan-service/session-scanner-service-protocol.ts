import { isAiVaultTitleAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { ConversationReferencePage } from '../../../shared/conversation-reference'
import type { ConversationTranscriptRead } from '../conversation-transcript-reader'
import type {
  AiVaultListResult,
  AiVaultSession,
  AiVaultSubagentListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { CachedAiVaultSessionTitle } from '../session-titles/session-title-file-reader'
import type {
  AiVaultSessionTitleRequest,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import type { AiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import type { SessionSearchHostScope } from '../../ai-vault-search/session-search-service'
import type { SessionSearchScanRoots } from '../../ai-vault-search/discovery/session-search-scan-roots'
import type { ReadAiVaultFirstUserPromptArgs } from '../prompts/session-first-user-prompt-read'
import type { GuestReaderFailure } from '../scanners/opencode/reader-transport/opencode-wsl-guest-reader-failure'
import type { OpenCodeWslRuntime } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import type { SessionParseCachePersistenceOptions } from '../parse-cache/session-parse-cache-persistence'
import type { AiVaultScanOptions } from '../session-scanner-types'
import type { AiVaultScanWork } from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'

export const AI_VAULT_SERVICE_PROTOCOL_VERSION = 2

// Why pages: one message for a whole history is one string the size of every session in main's heap.
export const AI_VAULT_SERVICE_SESSIONS_PAGE_SIZE = 200

export type AiVaultServiceScanOptions = Omit<AiVaultScanOptions, 'signal' | 'onSessionFound'>

export type AiVaultServiceLane = 'cache' | 'interactive' | 'conversationRead'
export type AiVaultServiceOperation =
  | 'scan'
  | 'titles'
  | 'subagents'
  | 'firstPrompt'
  | 'conversationRead'
  | 'searchSessions'
  | 'searchStatus'
  | 'searchReconcile'
  | 'searchClear'

const AI_VAULT_SERVICE_OPERATIONS: ReadonlySet<string> = new Set<AiVaultServiceOperation>([
  'scan',
  'titles',
  'subagents',
  'firstPrompt',
  'conversationRead',
  'searchSessions',
  'searchStatus',
  'searchReconcile',
  'searchClear'
])

export type AiVaultServiceSubagentRequest = {
  agent: 'claude' | 'omp'
  parentFilePath: string
}

/** Fallback roots for standalone callers; production refreshes parent-owned homes each full sweep. */
export type AiVaultSessionSearchInit = {
  databasePath: string
  settings: AiVaultSearchSettings
  roots: SessionSearchScanRoots
  /** Monotonic parent epoch so stale child searchState updates are ignored after reconfig/respawn. */
  epoch?: number
}

export type AiVaultServiceInit = {
  type: 'init'
  protocol: typeof AI_VAULT_SERVICE_PROTOCOL_VERSION
  sessionParseCache: SessionParseCachePersistenceOptions | null
  sessionSearch: AiVaultSessionSearchInit | null
  pendingInvalidations?: string[]
}

export type AiVaultServiceRequestBody =
  | { type: 'request'; operation: 'conversationRead'; request: ConversationTranscriptRead }
  | { type: 'request'; operation: 'scan'; options: AiVaultServiceScanOptions }
  | {
      type: 'request'
      operation: 'titles'
      requests: AiVaultSessionTitleRequest[]
      wslOpenCodeReaders?: readonly OpenCodeWslRuntime[]
    }
  | {
      type: 'request'
      operation: 'subagents'
      request: AiVaultServiceSubagentRequest
    }
  | {
      type: 'request'
      operation: 'firstPrompt'
      request: ReadAiVaultFirstUserPromptArgs
    }
  | {
      type: 'request'
      operation: 'searchSessions'
      request: AiVaultSearchRequest
      /** Host-resolved scope kept outside the wire request’s size cap. */
      hostScope?: SessionSearchHostScope
    }
  | { type: 'request'; operation: 'searchStatus' }
  | { type: 'request'; operation: 'searchReconcile' }
  | { type: 'request'; operation: 'searchClear' }

export type AiVaultServiceRequest = AiVaultServiceRequestBody & { id: number }

export type AiVaultServiceParentMessage =
  | AiVaultServiceInit
  | AiVaultServiceRequest
  | { type: 'cancel'; id: number }
  | { type: 'invalidate'; generation: number; paths: string[] }
  // Fire-and-forget settings update; root changes replace the search instance.
  | { type: 'sessionSearch'; init: AiVaultSessionSearchInit }
  | {
      type: 'sessionSearchRoots'
      id: number
      roots: SessionSearchScanRoots | null
    }
  | { type: 'shutdown' }
  // Main's WSL stop and wake notes, so the child's transcript gate never trusts a stale running read.
  | { type: 'wslDistroNote'; kind: 'stopped' | 'woken'; distro: string; shellExit?: boolean }

export type AiVaultServiceResultValue =
  | { operation: 'conversationRead'; value: Omit<ConversationReferencePage, 'reference'> }
  | {
      operation: 'scan'
      // Throttled progress may omit the final work tally.
      value: {
        result: AiVaultListResult
        durationMs: number
        work: AiVaultScanWork | null
      }
      // Child-only: an Unlimited list read back from its index instead of `result.sessions`.
      pages?: (pageSize: number) => AsyncGenerator<AiVaultSession[]>
    }
  | { operation: 'titles'; value: AiVaultSessionTitlesResult }
  | { operation: 'subagents'; value: AiVaultSubagentListResult }
  | { operation: 'firstPrompt'; value: { prompt: string | null } }
  | { operation: 'searchSessions'; value: AiVaultSearchResponse }
  | { operation: 'searchStatus'; value: AiVaultSearchStatus }
  | { operation: 'searchReconcile'; value: null }
  | { operation: 'searchClear'; value: null }

export type AiVaultServiceChildMessage =
  | { type: 'trace'; record: unknown }
  | { type: 'sessionSearchRoots'; id: number }
  | { type: 'guestReaderFailed'; failure: GuestReaderFailure }
  | {
      type: 'ready'
      protocol: typeof AI_VAULT_SERVICE_PROTOCOL_VERSION
      pid: number
    }
  | ({ type: 'result'; id: number } & AiVaultServiceResultValue)
  | { type: 'error'; id: number; message: string; retryable: boolean }
  | { type: 'invalidated'; generation: number }
  | { type: 'progress'; id: number; work: AiVaultScanWork }
  // Progressive deltas emitted during long scans; never stored as the final answer.
  | { type: 'partialSessions'; id: number; sessions: AiVaultSession[] }
  // A scan's sessions arrive in pages before its result, which then carries none.
  | { type: 'sessions'; id: number; sessions: AiVaultSession[] }
  // Reports whether background search indexing has settled so the parent can retire an idle child.
  | { type: 'searchState'; idle: boolean; status: AiVaultSearchStatus; epoch: number }

/** Isolate conversation reference reads and keep interactive requests off the scan/title cache lane. */
export function aiVaultServiceLane(operation: AiVaultServiceOperation): AiVaultServiceLane {
  if (operation === 'scan' || operation === 'titles') {
    return 'cache'
  }
  if (operation === 'conversationRead') {
    return 'conversationRead'
  }
  return 'interactive'
}

export function isAiVaultServiceRequest(value: unknown): value is AiVaultServiceRequest {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'type' in value &&
    value.type === 'request' &&
    'id' in value &&
    Number.isSafeInteger(value.id) &&
    'operation' in value &&
    typeof value.operation === 'string' &&
    AI_VAULT_SERVICE_OPERATIONS.has(value.operation)
  )
}

function isGuestReaderFailure(value: unknown): value is GuestReaderFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'distro' in value &&
    typeof value.distro === 'string' &&
    'reason' in value &&
    (value.reason === 'crashed' || value.reason === 'timed_out') &&
    'code' in value &&
    (value.code === null || Number.isInteger(value.code))
  )
}

export function isAiVaultServiceChildMessage(value: unknown): value is AiVaultServiceChildMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const message = value as Record<string, unknown>
  if (message.type === 'trace') {
    return true
  }
  if (message.type === 'ready') {
    return message.protocol === AI_VAULT_SERVICE_PROTOCOL_VERSION && Number.isInteger(message.pid)
  }
  if (message.type === 'sessionSearchRoots') {
    return Number.isSafeInteger(message.id)
  }
  if (message.type === 'guestReaderFailed') {
    return isGuestReaderFailure(message.failure)
  }
  if (message.type === 'invalidated') {
    return Number.isSafeInteger(message.generation)
  }
  if (message.type === 'progress') {
    return (
      Number.isSafeInteger(message.id) &&
      typeof message.work === 'object' &&
      message.work !== null &&
      !Array.isArray(message.work)
    )
  }
  if (message.type === 'sessions' || message.type === 'partialSessions') {
    return Number.isSafeInteger(message.id) && Array.isArray(message.sessions)
  }
  if (message.type === 'searchState') {
    return (
      typeof message.idle === 'boolean' &&
      Number.isSafeInteger(message.epoch) &&
      isAiVaultSearchStatusPayload(message.status)
    )
  }
  return (message.type === 'result' || message.type === 'error') && Number.isSafeInteger(message.id)
}

function isAiVaultSearchStatusPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const status = value as Record<string, unknown>
  return (
    typeof status.enabled === 'boolean' &&
    typeof status.phase === 'string' &&
    typeof status.filesIndexed === 'number' &&
    typeof status.filesDue === 'number' &&
    typeof status.filesFailed === 'number' &&
    Array.isArray(status.degradedRoots) &&
    typeof status.generation === 'number'
  )
}

export function cacheServiceTitle(
  titleIndex: Map<string, CachedAiVaultSessionTitle>,
  title: CachedAiVaultSessionTitle,
  maxEntries = 1_024
): void {
  const key = `${title.agent}\0${title.sessionId}`
  titleIndex.delete(key)
  titleIndex.set(key, title)
  while (titleIndex.size > maxEntries) {
    const oldest = titleIndex.keys().next().value
    if (oldest === undefined) {
      break
    }
    titleIndex.delete(oldest)
  }
}

export function cacheServiceSessionTitles(
  titleIndex: Map<string, CachedAiVaultSessionTitle>,
  sessions: readonly AiVaultSession[]
): void {
  for (const session of sessions) {
    if (isAiVaultTitleAgent(session.agent) && session.title.trim()) {
      cacheServiceTitle(titleIndex, {
        agent: session.agent,
        sessionId: session.sessionId,
        title: session.title.trim(),
        ...(session.titleKind ? { kind: session.titleKind } : { transcriptPath: session.filePath })
      })
    }
  }
}
