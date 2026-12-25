// What a tab change writes on a chat's record.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export type AgentSessionTabVisibilityOptions = {
  writerFence?: Int32Array
  check?: () => void
  capture?: (tabId: string | null) => void
  /** Hide the tab but keep the chat open (see `isSessionInBackground`). */
  background?: boolean
  /** The user closed the tab (see `userClosedAt`). */
  userClose?: boolean
  now?: number
}

/** `retired` is the tab the chat held before the change, or null. */
export function stampAgentSessionTabChange(
  records: Map<string, AgentSessionRecord>,
  change: {
    sessionId: string
    visible: boolean
    background?: true
    userClose?: true
    now?: number
  },
  retired: string | null
): void {
  const { sessionId, visible, background, userClose, now } = change
  const record = records.get(sessionId)
  if (!record || now === undefined) {
    return
  }
  // Every reopen as a tab is recorded, even seconds after the last: finished-task close keeps a
  // chat reopened after its newest item closed, and quiet-chat close restarts from it.
  if (visible && retired === null) {
    records.set(sessionId, { ...record, reopenedAt: now })
  }
  // Only a close that took a tab: a repeated one must not relist a chat the user removed.
  if (userClose && !visible && !background && retired !== null) {
    // A clock step must not date this close before the reopen it follows.
    records.set(sessionId, { ...record, userClosedAt: Math.max(now, record.reopenedAt ?? 0) })
  }
}

export function clearAgentSessionUserClosedStamps(
  records: Map<string, AgentSessionRecord>,
  sessionIds: readonly string[]
): void {
  for (const sessionId of sessionIds) {
    const record = records.get(sessionId)
    if (record?.userClosedAt !== undefined) {
      const { userClosedAt: _userClosedAt, ...rest } = record
      records.set(sessionId, rest)
    }
  }
}
