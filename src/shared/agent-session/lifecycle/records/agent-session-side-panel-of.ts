import { isAgentSessionId } from '../../identity/agent-session-id'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import { isNonNegativeSafeInteger } from '../../../remote-runtime/ssh/ssh-retained-payload-limits'

const MAX_EPOCH_LENGTH = 512

/** Parent linkage for a tabless docked side-panel chat that incrementally syncs from its parent. */
export type AgentSessionSidePanelOf = {
  parentSessionId: string
  /** Last parent journal cursor whose messages were handed to this side panel's provider. */
  syncedCursor?: AgentJournalCursor
}

function isAgentJournalCursor(value: unknown): value is AgentJournalCursor {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const epoch: unknown = Reflect.get(value, 'epoch')
  const sequence: unknown = Reflect.get(value, 'sequence')
  return (
    typeof epoch === 'string' &&
    epoch.length > 0 &&
    epoch.length <= MAX_EPOCH_LENGTH &&
    isNonNegativeSafeInteger(sequence)
  )
}

export function isAgentSessionSidePanelOf(value: unknown): value is AgentSessionSidePanelOf {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const parentSessionId: unknown = Reflect.get(value, 'parentSessionId')
  const syncedCursor: unknown = Reflect.get(value, 'syncedCursor')
  return (
    isAgentSessionId(parentSessionId) &&
    (syncedCursor === undefined || isAgentJournalCursor(syncedCursor))
  )
}
