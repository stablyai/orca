import { appStoreActions } from '@/store/actions'
import type { SidebarThread } from '../thread-record'

/** Reads a plain terminal's whole tab, as showing it does: a bell belongs to the tab, not to one split. */
export function readTerminalBell({ worktree, tab }: Pick<SidebarThread, 'worktree' | 'tab'>): void {
  appStoreActions.readOnScreenAttention(
    { workspaceIds: [worktree.id], targets: [{ worktreeId: worktree.id, tabId: tab.id }] },
    { screenArrived: false, markersRead: true }
  )
}
