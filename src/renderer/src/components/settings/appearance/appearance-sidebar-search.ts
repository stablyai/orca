import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getSidebarSectionsEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.sidebarSections.title', 'Sidebar sections'),
  description: translate(
    'settings.sidebarSections.description',
    'Keep at least one section visible.'
  ),
  keywords: searchKeywords([
    ['dashboard.sidebar.projects', 'Projects'],
    ['dashboard.sidebar.workspaces', 'Workspaces'],
    ['bots.section.title', 'Bots'],
    ['threads.title', 'Threads'],
    ['auto.components.settings.appearance.search.648eeada79', 'hide'],
    ['auto.components.settings.appearance.search.ac79fe4a04', 'show']
  ])
}))

export const getLeftSidebarAppearanceEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.appearance.search.leftSidebarAppearance.0a5d3677f0',
    'Sidebar appearance'
  ),
  description: translate(
    'auto.components.settings.appearance.search.leftSidebarAppearance.tintDescription',
    'To follow terminal colors, choose Match Terminal for the light or dark theme.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
    ['auto.components.settings.appearance.search.leftSidebarAppearance.project', 'project'],
    ['auto.components.settings.appearance.search.leftSidebarAppearance.background', 'background'],
    ['auto.components.settings.appearance.search.leftSidebarAppearance.tint', 'tint']
  ])
}))

export const getWorkspaceCardLayoutEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.appearance.search.workspaceCardLayout.fc7c945fd9',
    'Workspace card layout'
  ),
  description: translate(
    'auto.components.settings.appearance.search.workspaceCardLayout.description',
    'Workspace cards can use compact or detailed layouts.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.appearance.search.workspaceCardLayout.compact', 'compact'],
    [
      'auto.components.settings.appearance.search.workspaceCardLayout.compactDisplay',
      'compact display'
    ],
    [
      'auto.components.settings.appearance.search.workspaceCardLayout.workspaceCards',
      'workspace cards'
    ],
    [
      'auto.components.settings.appearance.search.workspaceCardLayout.worktreeCards',
      'worktree cards'
    ],
    ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
    ['auto.components.settings.appearance.search.workspaceCardLayout.cardLayout', 'card layout'],
    [
      'auto.components.settings.appearance.search.workspaceCardLayout.workspaceOptions',
      'workspace options'
    ],
    ['auto.components.settings.appearance.search.workspaceCardLayout.detailed', 'detailed']
  ])
}))

export const getShowPinnedWorktreesInGroupsEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.appearance.search.showPinnedWorktreesInGroups.title',
      'Keep pinned worktrees in their lists'
    ),
    description: translate(
      'auto.components.settings.appearance.search.showPinnedWorktreesInGroups.description',
      'Show pinned worktrees in All, Project, Status and PR as well as Pinned.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.showPinnedWorktreesInGroups.pinned', 'pinned'],
      [
        'auto.components.settings.appearance.search.showPinnedWorktreesInGroups.worktree',
        'worktree'
      ],
      [
        'auto.components.settings.appearance.search.showPinnedWorktreesInGroups.workspace',
        'workspace'
      ],
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.showPinnedWorktreesInGroups.all', 'all'],
      ['auto.components.settings.appearance.search.showPinnedWorktreesInGroups.project', 'project'],
      ['auto.components.settings.appearance.search.showPinnedWorktreesInGroups.status', 'status'],
      ['auto.components.settings.appearance.search.showPinnedWorktreesInGroups.pr', 'pr'],
      [
        'auto.components.settings.appearance.search.showPinnedWorktreesInGroups.duplicate',
        'duplicate'
      ]
    ])
  })
)

export const getAlwaysShowSidebarHeaderControlsEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.appearance.search.alwaysShowSidebarHeaderControls.title',
      'Always show sidebar header buttons'
    ),
    description: translate(
      'auto.components.settings.appearance.search.alwaysShowSidebarHeaderControls.description',
      'Keep section header buttons visible instead of showing them on hover.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.6cf5f54ce1', 'button'],
      ['auto.components.settings.appearance.search.ac79fe4a04', 'show'],
      ['auto.components.settings.appearance.search.alwaysShowSidebarHeaderControls.hover', 'hover'],
      [
        'auto.components.settings.appearance.search.alwaysShowSidebarHeaderControls.header',
        'header'
      ]
    ])
  })
)

export const getSidebarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.9bc701a4d1', 'Show Tasks button'),
    description: translate(
      'auto.components.settings.appearance.search.9a248333c7',
      'Show the Tasks button at the top of the left sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.0d5a74b606', 'tasks'],
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.6cf5f54ce1', 'button'],
      ['auto.components.settings.appearance.search.648eeada79', 'hide'],
      ['auto.components.settings.appearance.search.ac79fe4a04', 'show'],
      ['auto.components.settings.appearance.search.2ee4810f38', 'github'],
      ['auto.components.settings.appearance.search.6b846424cc', 'linear']
    ])
  },
  {
    title: translate(
      'auto.components.settings.appearance.search.7f5d534f81',
      'Show Automations button'
    ),
    description: translate(
      'auto.components.settings.appearance.search.ae13a0d340',
      'Show the Automations button at the top of the left sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.b186f3cefb', 'automations'],
      ['auto.components.settings.appearance.search.58f4e22fa2', 'automation'],
      ['auto.components.settings.appearance.search.4c920ab2d1', 'schedule'],
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.6cf5f54ce1', 'button'],
      ['auto.components.settings.appearance.search.648eeada79', 'hide'],
      ['auto.components.settings.appearance.search.ac79fe4a04', 'show']
    ])
  },
  {
    title: translate(
      'auto.components.settings.appearance.search.1b404ee6ad',
      'Show Orca Mobile button'
    ),
    description: translate(
      'auto.components.settings.appearance.search.682293cadf',
      'Show the Orca Mobile button at the top of the left sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.74618577c7', 'mobile'],
      ['auto.components.settings.appearance.search.5e5b8878bf', 'phone'],
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.6cf5f54ce1', 'button'],
      ['auto.components.settings.appearance.search.648eeada79', 'hide'],
      ['auto.components.settings.appearance.search.ac79fe4a04', 'show'],
      ['auto.components.settings.appearance.search.839fb1e3ed', 'toolbox']
    ])
  },
  getSidebarSectionsEntry(),
  getShowPinnedWorktreesInGroupsEntry(),
  getAlwaysShowSidebarHeaderControlsEntry()
])
