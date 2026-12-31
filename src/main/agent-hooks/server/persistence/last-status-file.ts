import type { PersistedAgentExitEvidence } from '../exits/agent-exit-evidence'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

// Persist non-agent work too: mainAgent cannot describe shell/cron/notification work that affects hydration.
export type PersistedAgentHookEventPayload = Omit<
  EnrichedAgentHookEventPayload,
  | 'authorityRestartId'
  | 'statusAdmissionSession'
  | 'continuesOwnerSession'
  | 'continuesFromSession'
  | 'launchToken'
  | 'hostTurnRevision'
  | 'promptInteractionKey'
  | 'programStatus'
  | 'programStatusOnly'
  | 'waitReason'
  | 'waitReasonOnly'
  | 'restoredUnconfirmed'
  | 'relaunched'
  // Authority IDs and revision counters belong to the runtime that issued them.
  | 'observation'
  // Terminal handles belong to one runtime.
  | 'terminalHandle'
  | 'acceptedReply'
  | 'replyCandidate'
> & {
  /** Inventory matching only. Never publish this as a label or proof of life. */
  claudeTeammateTasks?: Record<string, string>
  turnBootId?: string
  launchTokenHash?: string
}

export type PersistedAgentHookAuthorityCommitment = {
  paneKey: string
  launchTokenHash: string
  connectionId: string | null
  tabId?: string
  worktreeId?: string
  observedAt: number
}

export type LastStatusFile = {
  version: number
  entries: Record<string, PersistedAgentHookEventPayload>
  authorityCommitments?: Record<string, PersistedAgentHookAuthorityCommitment>
  /** Proven agent exits whose rows were reconciled away; absent from older files. */
  agentExits?: PersistedAgentExitEvidence[]
}

// Version 1 lacked ordering clocks; mismatched caches hydrate empty.
export const LAST_STATUS_FILE_VERSION = 2

// Routine saves never wait on a lock; quit-time flushes wait at most this long.
export const STATUS_FLUSH_BUSY_TIMEOUT_MS = 200
