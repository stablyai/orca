import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionTabListsDeps } from '../publication/session-tab-lists-contract'

type TabListFences = Pick<SessionTabListsDeps, 'sessions' | 'startupPrompts'>

/** The rows less every terminal the exit filters retire and every launch draft already sent. */
export function fencedTabList(
  { sessions, startupPrompts }: TabListFences,
  rows: RuntimeMobileSessionTabsSnapshot
): RuntimeMobileSessionTabsSnapshot {
  return sessions.sessionSurfaceMembership.fenceSnapshot(
    startupPrompts().nativeChatDraftResolutions.applyFence(rows)
  )
}

/** As `fencedTabList`, for rows about to be held: a sent draft these rows no longer carry needs no fence any more. */
export function settleAndFenceTabList(
  fences: TabListFences,
  rows: RuntimeMobileSessionTabsSnapshot
): RuntimeMobileSessionTabsSnapshot {
  fences.startupPrompts().nativeChatDraftResolutions.reconcile(rows)
  return fencedTabList(fences, rows)
}
