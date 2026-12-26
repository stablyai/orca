import type React from 'react'
import {
  Blocks,
  BookOpen,
  CalendarClock,
  CalendarDays,
  Files,
  List,
  Smartphone
} from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import type { AppRailDestinationId } from './app-rail-layout'

export const APP_RAIL_DESTINATION_ICONS: Record<
  AppRailDestinationId,
  React.ComponentType<React.SVGProps<SVGSVGElement> & { size?: number; strokeWidth?: number }>
> = {
  tasks: List,
  automations: CalendarClock,
  calendar: CalendarDays,
  artifacts: Files,
  skills: BookOpen,
  plugins: Blocks,
  mobile: Smartphone
}

export function getAppRailDestinationLabel(id: AppRailDestinationId, t: Translate): string {
  switch (id) {
    case 'tasks':
      return t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks')
    case 'automations':
      return t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')
    case 'calendar':
      return t('appRail.calendar', 'Calendar & To-Do')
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
