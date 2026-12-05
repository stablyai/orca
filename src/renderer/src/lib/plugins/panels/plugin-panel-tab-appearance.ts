import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '@/store'
import {
  sendTabChangeToLayoutOwner,
  type TabChange
} from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'

/** A panel tab's own change: main's frame draws it where main owns the layout, this window otherwise. */
function changePluginPanelTab(tabId: string, change: TabChange, local: () => void): void {
  const state = useAppStore.getState()
  const tab = state.getTab(tabId) ?? undefined
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !sendTabChangeToLayoutOwner(state, tab, change, local)) {
    local()
  }
}

/** Names a panel tab; null gives the panel's own title back. */
export function setPluginPanelTabTitle(tabId: string, title: string | null): void {
  changePluginPanelTab(
    tabId,
    (id) => ({ type: 'renameTab', tabId: id, kind: 'custom', title }),
    () => useAppStore.getState().setTabCustomLabel(tabId, title)
  )
}

export function setPluginPanelTabColor(tabId: string, color: string | null): void {
  changePluginPanelTab(
    tabId,
    (id) => ({ type: 'setTabProps', tabId: id, color }),
    () => useAppStore.getState().setUnifiedTabColor(tabId, color)
  )
}
