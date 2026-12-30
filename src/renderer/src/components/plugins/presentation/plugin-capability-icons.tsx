// @protected-copy: the consent's access areas are not a language pack's to reword.
import {
  Activity,
  Bell,
  Bot,
  CirclePlay,
  Database,
  Eye,
  FilePen,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  History,
  CalendarDays,
  Mail,
  KeyRound,
  Palette,
  ScrollText,
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Workflow,
  type LucideIcon
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

const CAPABILITY_ICONS: Record<string, LucideIcon> = {
  'workspace:read': Eye,
  'workspace:write': FolderOpen,
  'workspace:create': GitBranchPlus,
  'agent:read': Activity,
  'agent:launch': CirclePlay,
  'terminal:send': SquareTerminal,
  'terminal:read': ScrollText,
  'notifications:show': Bell,
  'storage:own': Database,
  'secrets:own': KeyRound,
  'settings:own': Settings2,
  'appearance:write': Palette,
  'automation:read': Workflow,
  'automation:write': Workflow,
  'history:read': History,
  'google:accounts': KeyRound,
  'google:gmail:read': Mail,
  'google:gmail:draft': Mail,
  'google:calendar:read': CalendarDays,
  'google:calendar:write': CalendarDays
}

export const PLUGIN_EDITOR_ICON = FilePen

export function pluginCapabilityIcon(kind: string): LucideIcon {
  return CAPABILITY_ICONS[kind] ?? ShieldCheck
}

type PluginAccessArea = 'workspaces' | 'agents' | 'terminals' | 'automations' | 'history' | 'google'
type PluginAccessAreaTag = { key: string; icon: LucideIcon; label: string }

const AREA_OF: Record<string, PluginAccessArea | 'appearance' | 'notifications' | 'data'> = {
  'workspace:read': 'workspaces',
  'workspace:write': 'workspaces',
  'workspace:create': 'workspaces',
  'agent:read': 'agents',
  'agent:launch': 'agents',
  'terminal:send': 'terminals',
  'terminal:read': 'terminals',
  'automation:read': 'automations',
  'automation:write': 'automations',
  'history:read': 'history',
  'google:accounts': 'google',
  'google:gmail:read': 'google',
  'google:gmail:draft': 'google',
  'google:calendar:read': 'google',
  'google:calendar:write': 'google',
  'appearance:write': 'appearance',
  'notifications:show': 'notifications',
  'storage:own': 'data',
  'secrets:own': 'data',
  'settings:own': 'data'
}

function areaTag(area: (typeof AREA_OF)[string], t: Translate): Omit<PluginAccessAreaTag, 'key'> {
  switch (area) {
    case 'workspaces':
      return {
        icon: GitBranch,
        label: t('auto.components.settings.PluginInstallConsent.area.workspaces', 'Workspaces')
      }
    case 'agents':
      return {
        icon: Bot,
        label: t('auto.components.settings.PluginInstallConsent.area.agents', 'Agents')
      }
    case 'terminals':
      return {
        icon: SquareTerminal,
        label: t('auto.components.settings.PluginInstallConsent.area.terminals', 'Terminals')
      }
    case 'automations':
      return {
        icon: Workflow,
        label: t('auto.components.settings.PluginInstallConsent.area.automations', 'Automations')
      }
    case 'history':
      return {
        icon: History,
        label: t('auto.components.settings.PluginInstallConsent.area.history', 'History')
      }
    case 'google':
      return {
        icon: ShieldCheck,
        label: t('auto.components.settings.PluginInstallConsent.area.google', 'Google')
      }
    case 'appearance':
      return {
        icon: Palette,
        label: t('auto.components.settings.PluginInstallConsent.area.appearance', 'Appearance')
      }
    case 'notifications':
      return {
        icon: Bell,
        label: t(
          'auto.components.settings.PluginInstallConsent.area.notifications',
          'Notifications'
        )
      }
    case 'data':
      return {
        icon: Database,
        label: t('auto.components.settings.PluginInstallConsent.area.ownData', 'Its own data')
      }
  }
}

/** One tag per area a plugin's access touches, in a fixed reading order. */
export function pluginAccessAreaTags(
  kinds: readonly string[],
  fileTypes: readonly string[],
  t: Translate = translate
): PluginAccessAreaTag[] {
  const areas = new Set(kinds.flatMap((kind) => (AREA_OF[kind] ? [AREA_OF[kind]] : [])))
  const order = [
    'workspaces',
    'agents',
    'terminals',
    'automations',
    'history',
    'google',
    'appearance',
    'notifications',
    'data'
  ] as const
  const tags: PluginAccessAreaTag[] = order
    .filter((area) => areas.has(area))
    .map((area) => ({ key: area, ...areaTag(area, t) }))
  if (fileTypes.length > 0) {
    tags.splice(Math.min(3, tags.length), 0, {
      key: 'files',
      icon: PLUGIN_EDITOR_ICON,
      label: t('auto.components.settings.PluginInstallConsent.area.files', '{{value0}} files', {
        value0: fileTypes.join(', ')
      })
    })
  }
  return tags
}
