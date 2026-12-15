// Split out of chat-file-cleanup.ts to keep that file under the line ratchet.

import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'

export type ChatFileCleanupRecord = Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'lease'> &
  Partial<Pick<AgentSessionRecord, 'accountHome' | 'launchedAccount' | 'location'>>

export type ChatFileCleanupCandidate = {
  path: string
  folderName?: string
  minAgeMs?: number
  remove?: () => Promise<boolean | void>
}

export type ChatFileCleanupEntry = {
  name: string
  appliesToStrip?: (record: ChatFileCleanupRecord) => boolean
  stripAtRest?: (record: ChatFileCleanupRecord) => Promise<boolean | void>
  removeForChat: (record: ChatFileCleanupRecord) => Promise<void>
  listCandidates?: (isStopped?: () => boolean) => Promise<readonly ChatFileCleanupCandidate[]>
}

export type ChatFileCleanupDeps = {
  stateDirectory: string
  /** Include unreadable chats; null means the roster cannot be trusted. */
  listHeldSessionIds: () => readonly string[] | null
  /** Null when the store is read-only or unavailable. */
  listRecords: () => readonly ChatFileCleanupRecord[] | null
  getRecord: (sessionId: string) => ChatFileCleanupRecord | null | undefined
  hasLiveChild: (sessionId: string) => boolean
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  reconcileRestartLeases?: () => Promise<void>
  deleteSessionCheckpoints: (sessionId: string) => Promise<unknown>
  logger: StructuredAgentSessionLogger
  now?: () => number
  remove?: (path: string) => Promise<void>
  extraEntries?: readonly ChatFileCleanupEntry[]
  entries?: readonly ChatFileCleanupEntry[]
}

export type ChatFileCleanupSweepResult = { removed: number; stripped: number; failed: number }

export type ChatFileCleanup = {
  chatAgentEnded: (record: ChatFileCleanupRecord) => Promise<void>
  chatForgotten: (record: ChatFileCleanupRecord) => Promise<void>
  sweep: (isStopped?: () => boolean) => Promise<ChatFileCleanupSweepResult>
  start: () => () => void
}

export type ChatFileCleanupHost = { deleteSessionCheckpoints?: (id: string) => Promise<unknown> }
