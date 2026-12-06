import type { TabReference } from '../../../../shared/tab-reference/tab-reference'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type {
  RuntimeMobileSessionAgentTab,
  RuntimeMobileSessionSnapshotTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type VisibleStructuredSessionRow = {
  sessionId: string
  workspaceId: string
  agent: StructuredAgentId
}

export type VisibleSessionRecoveryResult = {
  changedWorktrees: Set<string>
  repairedWorktrees: Set<string>
  referenceChangedWorktrees: Set<string>
}

export type ChatTabReferenceSource = 'layout' | 'admission'

export type ResolvedChatTabReference = {
  reference: TabReference
  source: ChatTabReferenceSource
}

export function chatTabReferenceFields(resolved: ResolvedChatTabReference | undefined) {
  return resolved ? { tabReference: resolved.reference, tabReferenceSource: resolved.source } : {}
}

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
): ResolvedChatTabReference | undefined {
  const slots = layout?.tabs.filter(
    (tab) => tab.kind === 'agent-session' && tab.entityId === sessionId
  )
  const admissionReference = structuredChatTabReference(attestedTabId, sessionId)
  if (slots?.length === 1 && (slots[0]?.id === resolvedTabId || Boolean(attestedTabId))) {
    const layoutReference = structuredChatTabReference(slots[0]!.id, sessionId)
    if (
      layoutReference &&
      admissionReference &&
      sameReference(layoutReference, admissionReference)
    ) {
      return { reference: admissionReference, source: 'admission' }
    }
    return layoutReference ? { reference: layoutReference, source: 'layout' } : undefined
  }
  return admissionReference ? { reference: admissionReference, source: 'admission' } : undefined
}

function sameReference(a: TabReference | undefined, b: TabReference): boolean {
  return (
    a?.unifiedTabId === b.unifiedTabId && a.kind === b.kind && a.orcaSessionId === b.orcaSessionId
  )
}

/** A current layout proof wins; ambiguity clears only references that lacked admission proof. */
export function applyChatTabReference(
  tab: RuntimeMobileSessionAgentTab,
  resolved: ResolvedChatTabReference | undefined
): RuntimeMobileSessionAgentTab {
  if (!resolved) {
    if (!tab.tabReference || tab.tabReferenceSource === 'admission') {
      return tab
    }
    const { tabReference: _reference, tabReferenceSource: _source, ...withoutReference } = tab
    return withoutReference
  }
  const same = sameReference(tab.tabReference, resolved.reference)
  const source = same && tab.tabReferenceSource === 'admission' ? 'admission' : resolved.source
  if (same && tab.tabReferenceSource === source) {
    return tab
  }
  return { ...tab, tabReference: resolved.reference, tabReferenceSource: source }
}

export function recoverChatTabReferences(
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  layout: WorkspaceLayout | undefined,
  sessionsByTabId: ReadonlyMap<string, { sessionId: string }>
): {
  tabs: RuntimeMobileSessionSnapshotTab[]
  references: Map<string, ResolvedChatTabReference>
  changed: boolean
} {
  const bySession = chatTabReferencesBySessionId(layout, sessionsByTabId.values())
  const references = new Map<string, ResolvedChatTabReference>()
  for (const [tabId, session] of sessionsByTabId) {
    const reference = bySession.get(session.sessionId)
    if (reference) {
      references.set(tabId, { reference, source: 'layout' })
    }
  }
  let changed = false
  const recovered = tabs.map((tab) => {
    if (tab.type !== 'agent-session' || !sessionsByTabId.has(tab.id)) {
      return tab
    }
    const next = applyChatTabReference(tab, references.get(tab.id))
    if (next !== tab) {
      changed = true
    }
    return next
  })
  return { tabs: recovered, references, changed }
}
