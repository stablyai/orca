import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  executionHostIdForStructuredTarget,
  legacyStructuredChatRenameOwner,
  structuredAgentSessionTargetForTab
} from '../session-ownership/structured-agent-session-owner'

const intents = new WeakMap<() => AppState, Map<string, object>>()

/** Why a rename stopped: a newer rename of the tab, the chat's tab closed, or the tab moved on. */
export type StructuredChatRenameStop = 'superseded' | 'tab-closed' | 'stale-action'

/** Capture the submitted chat and address before the rename module loads or navigation moves. */
export function captureStructuredChatRename(get: () => AppState, tab: Tab) {
  const state = get()
  const target = structuredAgentSessionTargetForTab(state, tab)
  const retainAlias = legacyStructuredChatRenameOwner(state, tab) === null
  const owner = target ? executionHostIdForStructuredTarget(target) : tab.executionHostId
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
  // Not createdAt: a host frame that drops and re-adds the tab rebuilds it, same chat and host.
  const current = () => {
    const entry = currentTab()
    return (
      slots.get(key) === intent &&
      entry?.worktreeId === tab.worktreeId &&
      entry.contentType === tab.contentType &&
      entry.entityId === tab.entityId &&
      entry.agentSessionAgent === tab.agentSessionAgent &&
      (!entry.executionHostId || entry.executionHostId === owner)
    )
  }
  return {
    target,
    owner,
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
      // Closed only when no tab shows the chat any more; a tab that does must say why nothing changed.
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
