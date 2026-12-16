import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { LivePermissionSession } from './acp-live-permission-mode'

// Monotonic pick sequence per session so stale retries cannot overwrite a newer choice.
const pickVersions = new WeakMap<object, number>()
// Latest picked choice per session so in-flight looser writes cannot re-enable auto-approval.
const latestPicks = new WeakMap<object, AgentChatPermissionChoice>()

export function nextAcpPermissionPickVersion(
  session: LivePermissionSession,
  mode?: AgentChatPermissionChoice
): number {
  const next = (pickVersions.get(session) ?? 0) + 1
  pickVersions.set(session, next)
  if (mode !== undefined) {
    latestPicks.set(session, mode)
    if (mode !== 'full-access' && session.permission === 'full-access') {
      session.permission = mode
    }
  } else {
    latestPicks.delete(session)
  }
  return next
}

export function acpPermissionPickVersion(session: LivePermissionSession): number {
  return pickVersions.get(session) ?? 0
}

/** The latest permission choice picked for `session`, before any deferred mode write lands. */
export function acpLatestPermissionPick(
  session: LivePermissionSession
): AgentChatPermissionChoice | undefined {
  return latestPicks.get(session)
}

export function applyConfirmedCommandPermission(
  session: LivePermissionSession,
  confirmed: AgentChatPermissionChoice,
  expectedVersion?: number
): void {
  const superseded =
    expectedVersion !== undefined && acpPermissionPickVersion(session) !== expectedVersion
  const latest = latestPicks.get(session)
  if (
    superseded ||
    (confirmed === 'full-access' && latest !== undefined && latest !== 'full-access')
  ) {
    if (session.permission === 'full-access') {
      session.permission = latest && latest !== 'full-access' ? latest : 'ask'
    }
    return
  }
  session.permission = confirmed
}
