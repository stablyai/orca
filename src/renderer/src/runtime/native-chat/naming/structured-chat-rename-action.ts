import type { AppState } from '@/store/types'
import { canonicalExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  executionHostIdForStructuredTarget,
  legacyStructuredChatRenameOwner,
  structuredAgentSessionTargetForTab
} from '../session-ownership/structured-agent-session-owner'

const intents = new WeakMap<() => AppState, Map<string, object>>()

/** Why a rename stopped before reaching the host. */
export type StructuredChatRenameStop = 'superseded' | 'tab-closed' | 'stale-action'

export function sameStructuredRenameHost(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  if (!left || !right) {
    return left === right
  }
  return (canonicalExecutionHostId(left) ?? left) === (canonicalExecutionHostId(right) ?? right)
}

/** Capture the submitted chat and address before the rename module loads or navigation moves. */
export function captureStructuredChatRename(get: () => AppState, tab: Tab) {
  const state = get()
  const target = structuredAgentSessionTargetForTab(state, tab)
  const retainAlias = legacyStructuredChatRenameOwner(state, tab) === null
  const owner = target ? executionHostIdForStructuredTarget(target) : tab.executionHostId
  const canonicalOwner = owner ? (canonicalExecutionHostId(owner) ?? owner) : undefined
  const alias = tab.customLabel ?? null
  const key = JSON.stringify([tab.worktreeId, tab.id])
  let pending = intents.get(get)
  if (!pending) {
    pending = new Map()
    intents.set(get, pending)
  }
  const slots = pending
  const intent = {}
  slots.set(key, intent)
  const currentTab = () =>
    get().unifiedTabsByWorktree[tab.worktreeId]?.find((entry) => entry.id === tab.id)
  // Omit createdAt and agentSessionAgent: host frame rebuilds or harness updates keep the same chat.
  const current = () => {
    const entry = currentTab()
    return (
      slots.get(key) === intent &&
      entry?.worktreeId === tab.worktreeId &&
      entry.contentType === tab.contentType &&
      entry.entityId === tab.entityId &&
      (!entry.executionHostId || sameStructuredRenameHost(entry.executionHostId, canonicalOwner))
    )
  }
  return {
    target,
    owner: canonicalOwner,
    retainAlias,
    current,
    // Alias retirement or another local edit must not cancel the addressed host command.
    aliasCurrent: () => current() && (currentTab()?.customLabel ?? null) === alias,
    /** Null while the tab still holds the submitted chat at the submitted address. */
    stopped: (): StructuredChatRenameStop | null => {
      if (slots.get(key) !== intent) {
        return 'superseded'
      }
      if (current()) {
        return null
      }
      // Closed only when no tab in the workspace still shows this tab or chat.
      const shown = (get().unifiedTabsByWorktree[tab.worktreeId] ?? []).some(
        (entry) =>
          entry.contentType === 'agent-session' &&
          (entry.id === tab.id || entry.entityId === tab.entityId)
      )
      return shown ? 'stale-action' : 'tab-closed'
    },
    finish: () => {
      if (slots.get(key) === intent) {
        slots.delete(key)
      }
    }
  }
}
