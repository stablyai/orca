import type { TabReference } from '../../../../shared/tab-reference/tab-reference'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

export function structuredChatTabReference(
  unifiedTabId: string | undefined,
  sessionId: string
): TabReference | undefined {
  return unifiedTabId ? { unifiedTabId, kind: 'chat', orcaSessionId: sessionId } : undefined
}

/** Recovery may name a slot only when this partition and workspace have exactly one for the session. */
export function chatTabReferencesBySessionId(
  layout: WorkspaceLayout | undefined,
  sessions: Iterable<{ sessionId: string }>
): Map<string, TabReference> {
  const references = new Map<string, TabReference>()
  const slotCounts = new Map<string, number>()
  const slotIds = new Map<string, string>()
  for (const tab of layout?.tabs ?? []) {
    if (tab.kind !== 'agent-session') {
      continue
    }
    slotCounts.set(tab.entityId, (slotCounts.get(tab.entityId) ?? 0) + 1)
    slotIds.set(tab.entityId, tab.id)
  }
  for (const session of sessions) {
    const reference =
      slotCounts.get(session.sessionId) === 1
        ? structuredChatTabReference(slotIds.get(session.sessionId), session.sessionId)
        : undefined
    if (reference) {
      references.set(session.sessionId, reference)
    }
  }
  return references
}

export function chatTabReferenceForPublication(
  layout: WorkspaceLayout | undefined,
  sessionId: string,
  attestedTabId: string | undefined,
  resolvedTabId: string | undefined
): TabReference | undefined {
  if (attestedTabId) {
    return structuredChatTabReference(attestedTabId, sessionId)
  }
  const slots = layout?.tabs.filter(
    (tab) => tab.kind === 'agent-session' && tab.entityId === sessionId
  )
  return slots?.length === 1 && slots[0]?.id === resolvedTabId
    ? structuredChatTabReference(resolvedTabId, sessionId)
    : undefined
}

export function recoverChatTabReferences(
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  layout: WorkspaceLayout | undefined,
  sessionsByTabId: ReadonlyMap<string, { sessionId: string }>
): {
  tabs: RuntimeMobileSessionSnapshotTab[]
  references: Map<string, TabReference>
  changed: boolean
} {
  const bySession = chatTabReferencesBySessionId(layout, sessionsByTabId.values())
  const references = new Map<string, TabReference>()
  for (const [tabId, session] of sessionsByTabId) {
    const reference = bySession.get(session.sessionId)
    if (reference) {
      references.set(tabId, reference)
    }
  }
  let changed = false
  const recovered = tabs.map((tab) => {
    const reference = references.get(tab.id)
    if (
      reference &&
      tab.type === 'agent-session' &&
      (tab.tabReference?.unifiedTabId !== reference.unifiedTabId ||
        tab.tabReference.orcaSessionId !== reference.orcaSessionId)
    ) {
      changed = true
      return { ...tab, tabReference: reference }
    }
    return tab
  })
  return { tabs: recovered, references, changed }
}
