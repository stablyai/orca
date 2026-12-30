import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutRefusalCode } from '#shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'

type View = { layout: WorkspaceLayout; shown: LayoutClientVisibility }

/** Only identifier fields are references. File records and view payloads can contain unrelated IDs. */
export function hiddenRemoteLayoutReference(
  value: object,
  workspace: string,
  viewOf: (key: string) => View | undefined,
  indexes = new Map<string, Set<string>>()
): LayoutRefusalCode | undefined {
  const hiddenTab = (key: string, id: string): boolean => {
    let hidden = indexes.get(key)
    if (!hidden) {
      const view = viewOf(key)
      if (!view) {
        return false
      }
      hidden = new Set()
      for (const tab of view.layout.tabs) {
        if (!view.shown.tab(tab)) {
          hidden.add(tab.id)
          if (tab.kind === 'terminal' || tab.kind === 'browser') {
            hidden.add(tab.entityId)
          }
        }
      }
      indexes.set(key, hidden)
    }
    return hidden.has(id)
  }
  const visit = (node: object, key: string): LayoutRefusalCode | undefined => {
    key = 'workspace' in node && typeof node.workspace === 'string' ? node.workspace : key
    const destination =
      'toWorkspace' in node && typeof node.toWorkspace === 'string' ? node.toWorkspace : key
    for (const [field, item] of Object.entries(node)) {
      if (
        ['groupId', 'toGroupId', 'besideGroupId', 'besideLastGroupId'].includes(field) &&
        typeof item === 'string' &&
        viewOf(destination)?.shown.group?.(item) === false
      ) {
        return 'group_not_found'
      }
      const ids =
        ['tabId', 'browserTabId', 'afterTabId'].includes(field) && typeof item === 'string'
          ? [item]
          : ['tabIds', 'closed'].includes(field) && Array.isArray(item)
            ? item
            : ['paneKey', 'paneKeys', 'slept', 'woken'].includes(field)
              ? (Array.isArray(item) ? item : [item]).map((pane) =>
                  typeof pane === 'string' ? parsePaneKey(pane)?.tabId : undefined
                )
              : []
      const tabKey = field === 'afterTabId' ? destination : key
      if (ids.some((id) => typeof id === 'string' && hiddenTab(tabKey, id))) {
        return 'tab_not_found'
      }
      if (
        ['moves', 'tabs', 'renames', 'alsoIn', 'records', 'replacement', 'split'].includes(field)
      ) {
        for (const child of Array.isArray(item) ? item : [item]) {
          if (child && typeof child === 'object') {
            const refused = visit(child, key)
            if (refused) {
              return refused
            }
          }
        }
      }
    }
    return undefined
  }
  return visit(value, workspace)
}
