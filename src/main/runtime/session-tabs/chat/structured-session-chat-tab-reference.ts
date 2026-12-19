import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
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

export function chatTabReferenceForPublication(
  layout: WorkspaceLayout | undefined,
  sessionId: string,
  attestedTabId: string | undefined,
  resolvedTabId: string | undefined,
  rowId?: string
): ResolvedChatTabReference | undefined {
  const slots = layout?.tabs.filter(
    (tab) => tab.kind === 'agent-session' && tab.entityId === sessionId
  )
  const reopenedId =
    (rowId && isReopenedChatTabId(rowId) ? rowId : undefined) ??
    (attestedTabId && isReopenedChatTabId(attestedTabId) ? attestedTabId : undefined)
  if (reopenedId) {
    if (attestedTabId === reopenedId) {
      const reference = structuredChatTabReference(reopenedId, sessionId)
      return reference ? { reference, source: 'admission' } : undefined
    }
    const matchingSlot = slots?.find((tab) => tab.id === reopenedId)
    const reference = structuredChatTabReference(matchingSlot?.id, sessionId)
    return reference ? { reference, source: 'layout' } : undefined
  }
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
    if (!tab.tabReference) {
      return tab
    }
    const validAdmission =
      tab.tabReferenceSource === 'admission' &&
      (!isReopenedChatTabId(tab.id) ||
        (tab.tabReference.unifiedTabId === tab.id &&
          tab.tabReference.orcaSessionId === tab.sessionId))
    if (validAdmission) {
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
  // An alias needs a unique slot for its session. A reopened row already names its slot.
  const uniqueSlot = new Map<string, string | null>()
  const reopenedSessions = new Map<string, string>()
  for (const slot of layout?.tabs ?? []) {
    if (slot.kind !== 'agent-session') {
      continue
    }
    uniqueSlot.set(slot.entityId, uniqueSlot.has(slot.entityId) ? null : slot.id)
    if (isReopenedChatTabId(slot.id)) {
      reopenedSessions.set(slot.id, slot.entityId)
    }
  }
  const references = new Map<string, ResolvedChatTabReference>()
  for (const [rowId, { sessionId }] of sessionsByTabId) {
    const slotId = isReopenedChatTabId(rowId)
      ? reopenedSessions.get(rowId) === sessionId
        ? rowId
        : undefined
      : (uniqueSlot.get(sessionId) ?? undefined)
    const reference = structuredChatTabReference(slotId, sessionId)
    if (reference) {
      references.set(rowId, { reference, source: 'layout' })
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
