import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

const EMPTY_PERSISTED_TAB_PROPS: ReadonlyMap<string, Pick<Tab, 'color' | 'isPinned'>> = new Map()

/** Index persisted browser tab color/pin props once per projection so listing N headless tabs stays O(N). */
export function indexPersistedBrowserTabProps(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  tabs: readonly { browserPageId: string }[]
): ReadonlyMap<string, Pick<Tab, 'color' | 'isPinned'>> {
  if (tabs.length === 0 || !session) {
    return EMPTY_PERSISTED_TAB_PROPS
  }
  const unifiedTabs = session.unifiedTabs?.[worktreeId]
  if (!unifiedTabs || unifiedTabs.length === 0) {
    return EMPTY_PERSISTED_TAB_PROPS
  }
  const result = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  const propsById = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  const propsByBrowserTabId = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  for (const candidate of unifiedTabs) {
    const props = { color: candidate.color, isPinned: candidate.isPinned }
    if (!propsById.has(candidate.id)) {
      propsById.set(candidate.id, props)
    }
    if (!propsById.has(candidate.entityId)) {
      propsById.set(candidate.entityId, props)
    }
    if (candidate.contentType === 'browser' && !propsByBrowserTabId.has(candidate.entityId)) {
      propsByBrowserTabId.set(candidate.entityId, props)
    }
  }
  for (const savedTab of session.browserTabsByWorktree?.[worktreeId] ?? []) {
    const props = propsByBrowserTabId.get(savedTab.id) ?? propsById.get(savedTab.id)
    if (!props) {
      continue
    }
    for (const page of session.browserPagesByWorkspace?.[savedTab.id] ?? []) {
      if (!result.has(page.id)) {
        result.set(page.id, props)
      }
    }
  }
  for (const { browserPageId: pageId } of tabs) {
    if (!result.has(pageId)) {
      const direct = propsById.get(pageId)
      if (direct) {
        result.set(pageId, direct)
      }
    }
  }
  return result
}
