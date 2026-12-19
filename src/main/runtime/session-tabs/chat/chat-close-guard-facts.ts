import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { revokeChatCloseFences } from '../../agent-session/agent-session-publication-fence'
import { reconcileChatTabIdentities } from './agent-session-tab-identity'

/** What `readChatCloseProtection` reads from a stored snapshot: the active tab, each group's active tab, active and pinned rows. */
function chatCloseGuardFacts(snapshot: RuntimeMobileSessionTabsSnapshot | undefined): string {
  return snapshot
    ? JSON.stringify([
        snapshot.activeTabId ?? null,
        (snapshot.tabGroups ?? []).map((group) => [group.id, group.activeTabId ?? null]),
        snapshot.tabs.filter((tab) => tab.isActive).map((tab) => tab.id),
        snapshot.tabs.filter((tab) => tab.isPinned).map((tab) => tab.id)
      ])
    : ''
}

/** A live window graph can select a tab before any profile save; a chat close pending at the journal must lose to it. */
export function reconcileChatTabsRevokingCloses(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined
): RuntimeMobileSessionTabsSnapshot {
  if (chatCloseGuardFacts(existing) !== chatCloseGuardFacts(snapshot)) {
    revokeChatCloseFences()
  }
  return reconcileChatTabIdentities(snapshot, existing)
}
