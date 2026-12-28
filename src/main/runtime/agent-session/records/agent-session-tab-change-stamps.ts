// What closing, reopening and Done write on a chat's record: which list its workspace shows it in.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'

export type { AgentSessionTabVisibilityOptions } from './agent-session-tab-table'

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
    const { userClosedAt: _userClosedAt, ...rest } = record
    records.set(sessionId, { ...rest, reopenedAt: now })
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

export function setAgentSessionUserDone(
  records: Map<string, AgentSessionRecord>,
  change: { sessionId: string; done: boolean; tabless: boolean; now: number }
): void {
  const { sessionId, done, tabless, now } = change
  const record = records.get(sessionId)
  if (!record) {
    return
  }
  if (done) {
    records.set(sessionId, { ...record, userDoneAt: now })
    return
  }
  const rest = withoutUserDone(record)
  // Dated now, so it returns among the newest closed chats and not folded away under its old close.
  records.set(
    sessionId,
    tabless ? { ...rest, userClosedAt: Math.max(now, record.reopenedAt ?? 0) } : rest
  )
}

/** Takes chats off their workspace's list, closed and Done alike. */
export function unlistAgentSessionChats(
  records: Map<string, AgentSessionRecord>,
  sessionIds: readonly string[]
): void {
  clearAgentSessionUserClosedStamps(records, sessionIds)
  for (const sessionId of sessionIds) {
    const record = records.get(sessionId)
    if (record?.userDoneAt !== undefined) {
      records.set(sessionId, withoutUserDone(record))
    }
  }
}

/** Only a request made after Done takes the chat back up; the turn Done stopped does not. */
export function endAgentSessionUserDone(
  record: AgentSessionRecord,
  requestedAt: number
): AgentSessionRecord {
  return record.userDoneAt !== undefined && requestedAt > record.userDoneAt
    ? withoutUserDone(record)
    : record
}

function withoutUserDone(record: AgentSessionRecord): AgentSessionRecord {
  const { userDoneAt: _userDoneAt, ...rest } = record
  return rest
}
