import type React from 'react'
import { Blocks, BookOpen, CalendarClock, Files, List, Smartphone } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { usePluginPagePanels } from '@/components/plugins/page/plugin-page-panels'
import {
  pluginPanelAccessibleTitle,
  pluginPanelNameKey,
  resolvePluginPanelIcon
} from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import type { AppRailCustomizeRow } from './app-rail-menu-focus'
import {
  APP_RAIL_DESTINATION_IDS,
  activatePluginRailPage,
  activateRailDestination,
  selectCurrentPluginRailPage,
  selectCurrentRailDestination,
  selectHiddenPluginRailPagesKey,
  selectShownRailDestinationsKey,
  setPluginRailPageShown,
  setRailDestinationShown,
  shownRailDestinationsFromKey,
  type AppRailDestinationId
} from './app-rail-destinations'

/** A page with a rail button: one of Orca's, or a plugin's `left-navigation` panel by its tab key. */
export type AppRailPageId = AppRailDestinationId | `plugin:${string}`

type RailIcon = (size: number, strokeWidth?: number, className?: string) => React.ReactNode

export type AppRailPage = {
  id: AppRailPageId
  label: string
  icon: RailIcon
  current: boolean
  /** The page moves focus itself when it opens, so a menu must not refocus its trigger. */
  ownsFocusOnOpen: boolean
  open: () => void
}

const DESTINATION_ICON: Record<AppRailDestinationId, typeof List> = {
  tasks: List,
  automations: CalendarClock,
  artifacts: Files,
  skills: BookOpen,
  plugins: Blocks,
  mobile: Smartphone
}

const iconOf =
  (Icon: React.ComponentType<React.SVGProps<SVGSVGElement> & { size?: number }>): RailIcon =>
  (size, strokeWidth, className) => (
    <Icon size={size} strokeWidth={strokeWidth} className={className} aria-hidden />
  )

/**
 * The rail's pages in rail order: Orca's destinations, then plugin pages. `pages` holds the shown ones (hidden is
 * never folded); `customizeRows` holds every page, shown or not, for the "…" menu.
 */
export function useAppRailPages(): {
  pages: AppRailPage[]
  customizeRows: AppRailCustomizeRow[]
  /** Every plugin page offered now, shown or hidden: it changes whenever the plugin list adds or drops one. */
  pluginPagesKey: string
} {
  const t = useTranslate()
  const shownDestinations = shownRailDestinationsFromKey(
    useAppStore(selectShownRailDestinationsKey)
  )
  const currentDestination = useAppStore(selectCurrentRailDestination)
  const pluginPanels = usePluginPagePanels()
  const hiddenPluginPages = useAppStore(selectHiddenPluginRailPagesKey).split(',')
  const currentPluginPage = useAppStore(selectCurrentPluginRailPage)

  // The list rows' labels, so the rail reads the same.
  const destinationLabel = (id: AppRailDestinationId): string => {
    switch (id) {
      case 'tasks':
        return t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks')
      case 'automations':
        return t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')
      case 'artifacts':
        return t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts')
      case 'skills':
        return t('auto.components.sidebar.SidebarNav.skills', 'Skills')
      case 'plugins':
        return t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')
      case 'mobile':
        return t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile')
    }
  }
  // The rail's fixed controls, whose names a plugin page must not take either.
  const fixedRailNames = [
    t('appRail.workspaces', 'Workspaces'),
    t('appRail.activity', 'Activity'),
    t('appRail.more', 'More'),
    t('appRail.customize', 'Customize'),
    t('appRail.account', 'Account'),
    t('auto.components.sidebar.SidebarSettingsHelpMenu.a428c25998', 'Settings')
  ]
  const destinations = APP_RAIL_DESTINATION_IDS.filter(
    (id) => id !== 'plugins' || !isWebClientLocation()
  ).map((id) => ({
    page: {
      id,
      label: destinationLabel(id),
      icon: iconOf(DESTINATION_ICON[id]),
      current: id === currentDestination,
      // Automations focuses its own title when opened.
      ownsFocusOnOpen: id === 'automations',
      open: () => activateRailDestination(id)
    } satisfies AppRailPage,
    shown: shownDestinations.includes(id),
    setShown: (shown: boolean) => setRailDestinationShown(id, shown)
  }))
  // A plugin page never reads as exactly one of the rail's own controls: such a title gets its plugin's name in front.
  const builtInNames = new Set(
    [...destinations.map(({ page }) => page.label), ...fixedRailNames].map(pluginPanelNameKey)
  )
  const pluginPages = pluginPanels.map((panel) => ({
    page: {
      id: panel.tabKey,
      label: pluginPanelAccessibleTitle(panel.pluginName, panel.title, builtInNames),
      icon: iconOf(resolvePluginPanelIcon(panel.icon, panel.iconPath)),
      current: panel.tabKey === currentPluginPage,
      ownsFocusOnOpen: false,
      open: () => activatePluginRailPage(panel.tabKey)
    } satisfies AppRailPage,
    shown: !hiddenPluginPages.includes(panel.tabKey),
    setShown: (shown: boolean) => setPluginRailPageShown(panel.tabKey, shown)
  }))
  const all = [...destinations, ...pluginPages]
  return {
    pluginPagesKey: pluginPanels.map((panel) => panel.tabKey).join(','),
    pages: all.filter((entry) => entry.shown).map((entry) => entry.page),
    customizeRows: all.map(({ page, shown, setShown }) => ({
      id: page.id,
      label: page.label,
      icon: page.icon(14, undefined, 'size-3.5'),
      shown,
      onToggle: () => setShown(!shown)
    }))
  }
}
