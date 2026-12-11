import React, { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { resolvePluginPanelIcon } from '../../right-sidebar/plugin-panels/plugin-panel-activity-items'
import { SidebarNavPageButton } from './sidebar-nav-page-button'

/** Entries for enabled plugins' `placement: "page"` panels, below the built-in pages. */
export function SidebarPluginPageNavButtons(): React.JSX.Element | null {
  const pluginSystemEnabled = useAppStore((s) => s.settings?.pluginSystemEnabled === true)
  const activeTabKey = useAppStore((s) =>
    s.activeView === 'plugin-page' ? s.activePluginPageTabKey : null
  )
  const openPluginPage = useAppStore((s) => s.openPluginPage)
  const panels = usePluginPanels()
  const pagePanels = useMemo(
    () => (pluginSystemEnabled ? panels.filter((panel) => panel.placement === 'page') : []),
    [panels, pluginSystemEnabled]
  )
  if (pagePanels.length === 0) {
    return null
  }
  return (
    <>
      {pagePanels.map((panel) => (
        <SidebarNavPageButton
          key={panel.tabKey}
          // Manifest titles are plugin-owned and render without app-catalog translation.
          label={panel.title}
          icon={resolvePluginPanelIcon(panel.icon, panel.iconPath)}
          active={activeTabKey === panel.tabKey}
          onClick={() => openPluginPage(panel.tabKey)}
        />
      ))}
    </>
  )
}
