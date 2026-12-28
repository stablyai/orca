import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsNavInstallStatus, SettingsNavSection } from './settings-navigation-types'
import { isBotsSettingsSection } from '../bots/bot-settings-section-ids'

// Sidebar pages group the existing sections; each section keeps its own id, visibility and deep links.
export type SettingsPageGroupId = 'top' | 'agents' | 'connections' | 'workspace' | 'app' | 'pinned'

type SettingsPageDefinition = {
  id: string
  group: SettingsPageGroupId
  titleKey: string
  titleDefault: string
  /** Existing section ids, in navigation order. The first visible one leads the page. */
  members: readonly string[]
  /** Members opened from a row on the page instead of stacked on it. */
  nested?: readonly string[]
}

export const SETTINGS_PAGE_GROUPS: readonly {
  id: SettingsPageGroupId
  titleKey: string | null
  titleDefault: string
}[] = [
  { id: 'top', titleKey: null, titleDefault: '' },
  { id: 'agents', titleKey: 'settings.pages.groups.agents', titleDefault: 'Agents' },
  { id: 'connections', titleKey: 'settings.pages.groups.connections', titleDefault: 'Connections' },
  { id: 'workspace', titleKey: 'settings.pages.groups.workspace', titleDefault: 'Workspace' },
  { id: 'app', titleKey: 'settings.pages.groups.app', titleDefault: 'App' }
]

export const SETTINGS_PAGES: readonly SettingsPageDefinition[] = [
  {
    id: 'general',
    group: 'top',
    titleKey: 'settings.pages.general',
    titleDefault: 'General',
    members: ['general', 'advanced', 'dev'],
    nested: ['advanced', 'dev']
  },
  {
    id: 'appearance',
    group: 'top',
    titleKey: 'settings.pages.appearance',
    titleDefault: 'Appearance',
    members: ['appearance']
  },
  {
    id: 'plugins',
    group: 'top',
    titleKey: 'settings.pages.plugins',
    titleDefault: 'Plugins',
    members: ['plugins']
  },
  {
    id: 'agents',
    group: 'agents',
    titleKey: 'settings.pages.agents',
    titleDefault: 'Agents',
    members: ['agents']
  },
  {
    id: 'accounts',
    group: 'agents',
    titleKey: 'auto.hooks.useSettingsNavigationMetadata.f70ac54d38',
    titleDefault: 'AI Provider Accounts',
    members: ['accounts']
  },
  {
    id: 'bots',
    group: 'agents',
    titleKey: 'settings.pages.bots',
    titleDefault: 'Bots',
    members: ['bots']
  },
  {
    id: 'chat-voice',
    group: 'agents',
    titleKey: 'settings.pages.chatVoice',
    titleDefault: 'Chat & voice',
    members: ['chat', 'voice']
  },
  {
    id: 'orchestration',
    group: 'agents',
    titleKey: 'settings.pages.orchestration',
    titleDefault: 'Orchestration',
    members: ['orchestration']
  },
  {
    id: 'automations',
    group: 'agents',
    titleKey: 'settings.pages.automations',
    titleDefault: 'Automations',
    members: ['automations']
  },
  {
    id: 'browser-computer-use',
    group: 'agents',
    titleKey: 'settings.pages.browserComputerUse',
    titleDefault: 'Browser & computer use',
    members: ['browser', 'computer-use']
  },
  {
    id: 'skills-mcp',
    group: 'agents',
    titleKey: 'settings.pages.skillsMcp',
    titleDefault: 'Skills & MCP',
    members: ['share-skills', 'mcp-servers']
  },
  {
    id: 'usage',
    group: 'agents',
    titleKey: 'auto.hooks.useSettingsNavigationMetadata.d72a58b5b9',
    titleDefault: 'Stats & Usage',
    members: ['stats']
  },
  {
    id: 'remote-hosts',
    group: 'connections',
    titleKey: 'settings.pages.remoteHosts',
    titleDefault: 'Remote hosts',
    members: ['servers', 'ssh']
  },
  {
    id: 'mobile',
    group: 'connections',
    titleKey: 'settings.pages.mobile',
    titleDefault: 'Mobile',
    members: ['mobile', 'mobile-emulator']
  },
  {
    id: 'integrations',
    group: 'connections',
    titleKey: 'settings.pages.integrations',
    titleDefault: 'Integrations',
    members: ['integrations', 'tasks', 'linear']
  },
  {
    id: 'sharing',
    group: 'connections',
    titleKey: 'settings.pages.sharing',
    titleDefault: 'Sharing',
    members: ['artifacts', 'shared-links']
  },
  {
    id: 'workspaces-input',
    group: 'workspace',
    titleKey: 'settings.pages.workspacesInput',
    titleDefault: 'Workspaces & input',
    members: ['workspace-cleanup', 'input', 'floating-workspace']
  },
  {
    id: 'terminal',
    group: 'workspace',
    titleKey: 'settings.pages.terminal',
    titleDefault: 'Terminal',
    members: ['terminal', 'quick-commands']
  },
  {
    id: 'git-review',
    group: 'workspace',
    titleKey: 'settings.pages.gitReview',
    titleDefault: 'Git & review',
    members: ['git']
  },
  {
    id: 'notifications',
    group: 'app',
    titleKey: 'settings.pages.notifications',
    titleDefault: 'Notifications',
    members: ['notifications']
  },
  {
    id: 'keyboard-shortcuts',
    group: 'app',
    titleKey: 'settings.pages.keyboardShortcuts',
    titleDefault: 'Keyboard shortcuts',
    members: ['shortcuts']
  },
  {
    id: 'privacy-security',
    group: 'app',
    titleKey: 'settings.pages.privacySecurity',
    titleDefault: 'Privacy & security',
    members: ['privacy', 'developer-permissions', 'session-history']
  },
  {
    id: 'experimental',
    group: 'app',
    titleKey: 'auto.hooks.useSettingsNavigationMetadata.225071c560',
    titleDefault: 'Experimental',
    members: ['experimental']
  },
  {
    id: 'orca-account',
    group: 'pinned',
    titleKey: 'auto.components.settings.orcaAccount.title',
    titleDefault: 'Orca Account',
    members: ['orca-account']
  }
]

const PAGE_BY_MEMBER = new Map<string, SettingsPageDefinition>(
  SETTINGS_PAGES.flatMap((page) => page.members.map((member) => [member, page] as const))
)

export function getSettingsPageDefinition(sectionId: string): SettingsPageDefinition | undefined {
  return PAGE_BY_MEMBER.get(sectionId)
}

export function isNestedSettingsSection(sectionId: string): boolean {
  return PAGE_BY_MEMBER.get(sectionId)?.nested?.includes(sectionId) ?? false
}

export type SettingsPageRow = {
  id: string
  group: SettingsPageGroupId
  title: string
  icon: SettingsNavSection['icon']
  badge?: string
  installStatus?: SettingsNavInstallStatus
  /** Visible member sections in navigation order; the first is where the row navigates. */
  members: readonly SettingsNavSection[]
  /** Per-bot pages, opened from the Bots page; they highlight the Bots row instead of listing under it. */
  children: readonly SettingsNavSection[]
}

export type SettingsPageNavGroup = {
  id: SettingsPageGroupId
  title: string | null
  pages: SettingsPageRow[]
}

const INSTALL_STATUS_PRIORITY: readonly SettingsNavInstallStatus[] = [
  'needs-attention',
  'update-available'
]

function pickInstallStatus(
  sections: readonly SettingsNavSection[]
): SettingsNavInstallStatus | undefined {
  for (const status of INSTALL_STATUS_PRIORITY) {
    if (sections.some((section) => section.installStatus === status)) {
      return status
    }
  }
  return sections.length === 1 ? sections[0].installStatus : undefined
}

export function buildSettingsPageRows(
  sections: readonly SettingsNavSection[],
  t: Translate = translate
): SettingsPageRow[] {
  const sectionById = new Map(sections.map((section) => [section.id, section] as const))
  const botSections = sections.filter(
    (section) => section.id !== 'bots' && isBotsSettingsSection(section.id)
  )
  return SETTINGS_PAGES.flatMap((page) => {
    const members = page.members.flatMap((id) => {
      const section = sectionById.get(id)
      return section ? [section] : []
    })
    if (members.length === 0) {
      return []
    }
    const lead = members[0]
    return [
      {
        id: page.id,
        group: page.group,
        title:
          members.length === 1 && page.members.length > 1
            ? lead.title
            : t(page.titleKey, page.titleDefault),
        icon: lead.icon,
        // Only a single-section page inherits a badge (Plugins Alpha); individual sections keep their own badges.
        badge: members.length === 1 ? lead.badge : undefined,
        installStatus: pickInstallStatus(members),
        members,
        children: page.id === 'bots' ? botSections : []
      }
    ]
  })
}

export function buildSettingsPageNavGroups(
  rows: readonly SettingsPageRow[],
  t: Translate = translate
): SettingsPageNavGroup[] {
  return SETTINGS_PAGE_GROUPS.flatMap((group) => {
    const pages = rows.filter((row) => row.group === group.id)
    if (pages.length === 0) {
      return []
    }
    return [
      {
        id: group.id,
        title: group.titleKey ? t(group.titleKey, group.titleDefault) : null,
        pages
      }
    ]
  })
}

export function findSettingsPageRow(
  rows: readonly SettingsPageRow[],
  sectionId: string
): SettingsPageRow | undefined {
  return rows.find(
    (row) =>
      row.members.some((section) => section.id === sectionId) ||
      row.children.some((child) => child.id === sectionId)
  )
}
