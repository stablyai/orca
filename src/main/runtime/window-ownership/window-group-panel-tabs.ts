import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { GroupTransferContext } from './window-group-commit'
import { ownerOfTab } from './window-group-ownership'

/** A panel can be open in both windows. Keep the receiver's live page when they rejoin. */
export function incomingPanelDuplicates(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  layout: WorkspaceLayout,
  tabIds: readonly string[],
  receiver: string
): string[] {
  const panels = layout.tabs.filter((tab) => tab.kind === 'plugin-panel')
  if (panels.length < 2) {
    return []
  }
  const shown = new Set<string>()
  const incoming = new Map<string, string>()
  for (const tab of panels) {
    if (ownerOfTab(ctx.state, () => layout, ws, tab.id) === receiver) {
      shown.add(tab.entityId)
    } else {
      incoming.set(tab.id, tab.entityId)
    }
  }
  return tabIds.filter((id) => {
    const key = incoming.get(id)
    if (!key) {
      return false
    }
    if (shown.has(key)) {
      return true
    }
    shown.add(key)
    return false
  })
}
