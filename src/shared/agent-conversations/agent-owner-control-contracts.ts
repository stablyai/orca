import type { AgentJournalApprovalItem } from '../agent-session/journal/agent-session-journal-types'

/** `orca permission list/allow/deny`: the owner's own program on this computer. */

/** A key is 32 random bytes in hex, made in Settings; the host keeps only its SHA-256. */
export const OWNER_CONTROL_KEY_PATTERN = /^[0-9a-f]{64}$/

export type PendingPermission = {
  /** Names one request of one chat as it reads now; a changed or later request has another. */
  id: string
  orcaSessionId: string
  workspace: string
  toolName: string | null
  /** The command or input the Allow/Deny card shows. */
  toolInput: string | null
  request: Omit<AgentJournalApprovalItem, 'kind' | 'options' | 'resolution'>
}

export type PermissionListResult = {
  permissions: PendingPermission[]
  /** Chats Orca could not read: their requests, if any, are missing above. */
  unreadableChats: string[]
}

export type PermissionAnswerResult = { id: string; decision: 'allow' | 'deny' }
