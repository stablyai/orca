import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { revokeChatCloseFences } from '../../agent-session/agent-session-publication-fence'
import { reconcileChatTabIdentities } from './agent-session-tab-identity'

/** What `readChatCloseProtection` reads from a stored snapshot: the active tab, each group's active tab, active and pinned rows. */
function chatCloseGuardFacts(snapshot: RuntimeMobileSessionTabsSnapshot | undefined): string {
  if (!snapshot) {
    return ''
  }
  return JSON.stringify([
    snapshot.activeTabId ?? null,
    (snapshot.tabGroups ?? []).map((group) => [group.id, group.activeTabId ?? null]),
    snapshot.tabs.filter((tab) => tab.isActive).map((tab) => tab.id),
    snapshot.tabs.filter((tab) => tab.isPinned).map((tab) => tab.id)
  ])
}

/** A live window graph can select a tab before any profile save; a chat close pending at the journal must lose to it. */
function revokeChatClosesOnGuardChange(
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  next: RuntimeMobileSessionTabsSnapshot
): void {
  if (chatCloseGuardFacts(existing) !== chatCloseGuardFacts(next)) {
    revokeChatCloseFences()
  }
}

/** Reconciles chat tab identities with the stored snapshot after revoking any pending close the change outruns. */
export function reconcileChatTabsRevokingCloses(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined
): RuntimeMobileSessionTabsSnapshot {
  revokeChatClosesOnGuardChange(existing, snapshot)
  return reconcileChatTabIdentities(snapshot, existing)
}
