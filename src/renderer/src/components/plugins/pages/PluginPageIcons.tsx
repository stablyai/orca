import React from 'react'
import { resolvePluginPanelIcon } from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import { WebsiteIcon } from '@/components/websites/WebsiteIcon'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'

import type { SidebarPage } from './plugin-pages'

export const PLUGIN_PAGE_DRAG_CLASSES =
  'touch-none data-dragging:z-10 data-dragging:bg-popover data-dragging:text-foreground data-dragging:shadow-md'
export const PLUGIN_PAGE_MORE_DROP_CLASSES =
  'data-[drop=into]:bg-theme-accent/20 data-[drop=into]:text-foreground data-[drop=into]:ring-2 data-[drop=into]:ring-theme-accent'

export function PluginPageIcon({
  page,
  size
}: {
  page: SidebarPage
  size: number
}): React.JSX.Element {
  if ('website' in page) {
    return <WebsiteIcon site={page.website} size={size} />
  }
  return React.createElement(resolvePluginPanelIcon(page.icon, page.iconPath), { size })
}

export function PluginPageFailedDot({ tabKey }: { tabKey: string }): React.JSX.Element | null {
  const failed = usePluginPanelsStore((state) => state.panelErrors[tabKey] === true)
  return failed ? (
    <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-destructive" />
  ) : null
}
