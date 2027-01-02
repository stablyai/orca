import {
  PLUGIN_PAGE_DRAG_CLASSES,
  PluginPageFailedDot,
  PluginPageIcon
} from '@/components/plugins/pages/PluginPageIcons'
import { PluginPageMenu } from '@/components/plugins/pages/PluginPageMenu'
import type { PluginPageLayout } from '@/components/plugins/pages/plugin-page-arrangement'
import { openPluginPage, pluginPageName } from '@/components/plugins/pages/plugin-pages'
import { ContextMenuTrigger } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import type { ActivePluginPanel } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { APP_RAIL_ICON_SIZE, AppRailButton, RailItem } from './AppRailButton'

// Every part is conditional: an always-present pseudo-element would take up room in the button.
const RAIL_LINE_CLASSES =
  "data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-0 data-[drop=before]:before:-top-2 data-[drop=before]:before:h-0.5 data-[drop=before]:before:rounded-full data-[drop=before]:before:bg-theme-accent data-[drop=before]:before:content-[''] data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-0 data-[drop=after]:after:-bottom-2 data-[drop=after]:after:h-0.5 data-[drop=after]:after:rounded-full data-[drop=after]:after:bg-theme-accent data-[drop=after]:after:content-['']"

/** One plugin page on the app rail. */
export function PluginPageRailIcon({
  page,
  layout,
  tabStop
}: {
  page: ActivePluginPanel
  layout: PluginPageLayout
  tabStop: boolean
}): React.JSX.Element {
  const name = pluginPageName(page)
  return (
    <PluginPageMenu tabKey={page.tabKey} layout={layout} vertical>
      <RailItem tooltip={name}>
        <ContextMenuTrigger asChild>
          <AppRailButton
            itemId={page.tabKey}
            data-plugin-page={page.tabKey}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            label={name}
            active={layout.open === page.tabKey}
            tabStop={tabStop}
            className={cn('relative', PLUGIN_PAGE_DRAG_CLASSES, RAIL_LINE_CLASSES)}
            icon={
              <>
                <PluginPageIcon page={page} size={APP_RAIL_ICON_SIZE} />
                <PluginPageFailedDot tabKey={page.tabKey} />
              </>
            }
            onClick={() => void openPluginPage(page.tabKey)}
          />
        </ContextMenuTrigger>
      </RailItem>
    </PluginPageMenu>
  )
}
