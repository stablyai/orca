import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getGeneralConfirmationSearchEntries } from './general-confirmations-search'
import { getSettingsFileSearchEntry } from './settings-file-search'
import { getGeneralSubPageTitle } from './general-sub-pages'
import { GENERAL_SETTING_ANCHORS, generalSetting } from './general-setting-anchors'
import type { SettingsSearchEntry } from '../search/settings-search'
import { getGeneralEditorSearchEntries } from '../editor/general-editor-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getGeneralProjectRuntimeSearchEntries } from './project-runtime/general-project-runtime-search'
import { getGeneralSupportSearchEntries } from './general-support-search'
import {
  getAutomaticUpdatesSearchEntry,
  getCheckForUpdatesSearchEntry,
  getRemoteServerUpdatesSearchEntry,
  getServerAutomaticUpdatesSearchEntry,
  getUpdateDelaySearchEntry
} from '../updates/updates-search'
import { getDefaultWorktreeHostSearchEntry } from './default-worktree-host-search'
import { getSystemTrayEntries } from '../appearance/appearance-system-presence-search'

export const getGeneralWorkspaceSearchDescriptors = createLocalizedCatalog(() => [
  generalSetting(GENERAL_SETTING_ANCHORS.folder, {
    title: translate('auto.components.settings.general.search.0e030ce4e3', 'Workspace directory'),
    description: translate(
      'auto.components.settings.general.search.d0bc793689',
      'Where Orca creates workspace folders.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.7baf524b04', 'workspace'],
      ['auto.components.settings.general.search.7887a2c262', 'folder'],
      ['auto.components.settings.general.search.fb4f338a3d', 'path'],
      ['auto.components.settings.general.search.df10666259', 'worktree'],
      ['auto.components.settings.appearance.search.fe192b060e', 'host'],
      ['auto.components.settings.agents.search.be59907510', 'override']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.worktrees, {
    title: translate(
      'auto.components.settings.general.search.externalWorktrees',
      'External worktrees'
    ),
    description: translate(
      'auto.components.settings.general.search.externalWorktreesDescription',
      'Choose whether worktrees created outside Orca appear by default.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.source', 'source'],
      ['settings.general.search.keywords.root', 'root'],
      ['settings.general.search.keywords.custom', 'custom'],
      ['settings.general.search.keywords.location', 'location'],
      ['settings.general.search.keywords.claude', 'Claude'],
      ['settings.general.search.keywords.gsd', 'GSD'],
      ['auto.components.settings.general.search.externalKeyword', 'external'],
      ['settings.general.search.keywords.nonOrca', 'non-Orca'],
      ['auto.components.settings.general.search.visibility', 'visibility'],
      ['auto.components.settings.general.search.sidebar', 'sidebar'],
      ['auto.components.settings.agents.search.87fffe6c20', 'show'],
      ['auto.components.settings.agents.search.2e188c771c', 'hide'],
      ['auto.components.settings.general.search.df10666259', 'worktree']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.nesting, {
    title: translate('settings.general.folder.perProject', 'Folder per project'),
    description: translate(
      'auto.components.settings.general.search.b9cffd374d',
      'Create workspaces inside a repo-named subfolder.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.11003cbcbd', 'Nest workspaces'],
      ['settings.general.search.keywords.nest', 'nest'],
      ['auto.components.settings.general.search.ec5049e510', 'nested'],
      ['auto.components.settings.general.search.9bde064915', 'subfolder'],
      ['auto.components.settings.general.search.93f6ec5e70', 'directory']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.openIn, {
    title: translate('auto.components.settings.general.search.da5c42780e', 'Open in apps'),
    description: translate(
      'auto.components.settings.general.search.a916662068',
      'Choose apps for the workspace’s Open in menu.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.b8093e9a93', 'open in'],
      ['auto.components.settings.general.search.5a9df5566f', 'open menu'],
      ['auto.components.settings.general.search.e1ee631696', 'editor'],
      ['auto.components.settings.general.search.8fb00fcd05', 'launcher'],
      ['auto.components.settings.general.search.0cb3d94f00', 'cursor'],
      ['auto.components.settings.general.search.ebf8f056b5', 'zed'],
      ['settings.general.openInMenu.keyword.windsurf', 'windsurf'],
      ['settings.general.openInMenu.keyword.devin', 'devin'],
      ['settings.general.openInMenu.keyword.devinDesktop', 'devin desktop'],
      ['settings.general.openInMenu.keyword.antigravity', 'antigravity'],
      ['auto.components.settings.general.search.dbeb1f348e', 'command'],
      ['auto.components.settings.general.search.68d03d9980', 'vscode'],
      ['auto.components.settings.general.search.c9d9636f24', 'finder'],
      ['auto.components.settings.general.search.6c2ce8457c', 'file explorer']
    ])
  })
])

export const getGeneralPreviewTabsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.general.previewTabs.title', 'Preview tabs'),
  description: translate(
    'settings.general.previewTabs.description',
    'Single-click to reuse a preview tab until you edit or pin it.'
  ),
  keywords: searchKeywords([
    [
      'auto.components.settings.GeneralPane.editor_preview_tabs',
      'Reuse a preview tab when browsing files'
    ],
    ['auto.components.settings.general.search.preview', 'preview'],
    ['auto.components.settings.general.search.2a254b725e', 'tab'],
    ['auto.components.settings.general.search.e1ee631696', 'editor'],
    ['auto.components.settings.general.search.reuse', 'reuse'],
    ['auto.components.settings.general.search.replace', 'replace'],
    ['auto.components.settings.general.search.explorer', 'explorer'],
    ['auto.components.settings.general.search.italic', 'italic'],
    ['auto.components.settings.general.search.browsing', 'browsing']
  ])
}))

export const getGeneralPairedSplitLayoutSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: GENERAL_SETTING_ANCHORS.pairedSplitLayout,
    title: translate(
      'settings.general.pairedSplitLayout.title',
      'Keep split layout separate on this computer'
    ),
    description: translate(
      'settings.general.pairedSplitLayout.description',
      'Keep tab-group splits, sizes, and tab placement local to this computer for workspaces on paired servers. Opening or closing a tab still syncs everywhere.'
    ),
    keywords: searchKeywords([
      ['settings.general.pairedSplitLayout.keywordSplitLayout', 'split layout'],
      ['settings.general.pairedSplitLayout.keywordTabGroups', 'tab groups'],
      ['settings.general.pairedSplitLayout.keywordPaired', 'paired'],
      ['settings.general.pairedSplitLayout.keywordPairedComputer', 'paired computer'],
      ['settings.general.pairedSplitLayout.keywordSeparate', 'separate'],
      ['settings.general.pairedSplitLayout.keywordPerDevice', 'per-device'],
      ['settings.general.pairedSplitLayout.keywordRemote', 'remote']
    ])
  })
)

export const getGeneralNavigationSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.general.search.b180c1041b', 'Tab order'),
    description: translate(
      'auto.components.settings.general.search.e53d585ed6',
      'Recent or tab strip.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.tabs', 'tabs'],
      ['auto.components.settings.general.search.ca812803ea', 'recent tab order'],
      ['auto.components.settings.general.search.2a254b725e', 'tab'],
      ['auto.components.settings.general.search.fe62b3f09f', 'ctrl'],
      ['auto.components.settings.general.search.750420dd9a', 'control'],
      ['auto.components.settings.general.search.54ba13831a', 'recent'],
      ['auto.components.settings.general.search.12ecc640a8', 'mru'],
      ['auto.components.settings.general.search.f8f0ac213a', 'sequential'],
      ['auto.components.settings.general.search.fb84767421', 'switch']
    ])
  },
  getGeneralPreviewTabsSearchEntry(),
  getGeneralPairedSplitLayoutSearchEntry()
])

export const getGeneralCliSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.general.cli.otherTerminals', '{{command}} in other terminals', {
      command: 'orca'
    }),
    description: translate(
      'auto.components.settings.general.search.ca529079bf',
      'Register or remove the Orca CLI command.'
    ),
    keywords: searchKeywords([
      translate('auto.components.settings.general.search.327e3fa70d', 'Orca CLI'),
      ['settings.general.search.keywords.command_line', 'command line'],
      ['auto.components.settings.general.search.924a660a78', 'cli'],
      ['auto.components.settings.general.search.fb4f338a3d', 'path'],
      ['auto.components.settings.general.search.88d3df9ce9', 'terminal'],
      ['auto.components.settings.general.search.dbeb1f348e', 'command'],
      ['auto.components.settings.general.search.0a00691c06', 'shell command']
    ]),
    cmdJKeywords: searchKeywords([
      ['auto.components.settings.general.search.924a660a78', 'cli'],
      ['auto.components.settings.general.search.fb4f338a3d', 'path'],
      ['auto.components.settings.general.search.dbeb1f348e', 'command'],
      ['auto.components.settings.general.search.0a00691c06', 'shell command']
    ]),
    targetSectionId: 'cli'
  },
  {
    targetSectionId: GENERAL_SETTING_ANCHORS.cliSkill,
    title: translate('settings.general.cli.skillTitle', 'Orca skill for agents'),
    description: translate(
      'auto.components.settings.general.search.244e3fb4c8',
      'Install the Orca skill so agents know to use the Orca CLI.'
    ),
    keywords: searchKeywords([
      translate('auto.components.settings.general.search.2d9f7b42df', 'Agent skill'),
      ['auto.components.settings.general.search.bda108e66c', 'skill'],
      ['auto.components.settings.general.search.baa263d6d8', 'agents']
    ])
  }
])

type GeneralUpdateSearchOptions = {
  includeAppUpdates?: boolean
  includeUpdateDelay?: boolean
  includeRemoteServerUpdates?: boolean
  /** The Updates heading and its Star action; false when the group has no row to show. */
  includeUpdatesHeading?: boolean
  /** Name of the picked server, when it can restart itself onto an update. */
  selfUpdatingServerLabel?: string
}

export function getGeneralUpdateSearchEntries(
  options: GeneralUpdateSearchOptions = {}
): SettingsSearchEntry[] {
  const includeAppUpdates = options.includeAppUpdates ?? !isWebClientLocation()
  const includeUpdateDelay = includeAppUpdates && (options.includeUpdateDelay ?? true)
  const includeRemoteServerUpdates = options.includeRemoteServerUpdates === true
  return [
    ...(includeAppUpdates
      ? [getAutomaticUpdatesSearchEntry(), getCheckForUpdatesSearchEntry()]
      : options.selfUpdatingServerLabel !== undefined
        ? [getServerAutomaticUpdatesSearchEntry(options.selfUpdatingServerLabel)]
        : []),
    ...(includeUpdateDelay ? [getUpdateDelaySearchEntry()] : []),
    ...(includeRemoteServerUpdates ? [getRemoteServerUpdatesSearchEntry()] : [])
  ]
}

type GeneralPaneSearchOptions = GeneralUpdateSearchOptions & {
  includeProjectRuntime?: boolean
  includeDefaultWorktreeHost?: boolean
  includeSettingsFile?: boolean
}

export function getGeneralPaneSearchEntries(
  options: GeneralPaneSearchOptions = {}
): SettingsSearchEntry[] {
  return [
    ...getGeneralWorkspaceSearchEntries(),
    ...(isWebClientLocation() || options.includeDefaultWorktreeHost === false
      ? []
      : [getDefaultWorktreeHostSearchEntry()]),
    ...getGeneralNavigationSearchEntries(),
    ...getSystemTrayEntries(),
    ...Object.values(getGeneralConfirmationSearchEntries()),
    ...getGeneralDestinationSearchEntries(),
    ...(options.includeUpdatesHeading === false ? [] : getGeneralUpdatesHeadingSearchEntries()),
    ...(options.includeProjectRuntime === false ? [] : getGeneralProjectRuntimeSearchEntries()),
    ...getGeneralEditorSearchEntries(),
    ...getGeneralCliSearchEntries(),
    ...(options.includeSettingsFile && !isWebClientLocation()
      ? [getSettingsFileSearchEntry()]
      : []),
    ...getGeneralUpdateSearchEntries(options),
    ...(options.includeUpdatesHeading === false ? [] : getGeneralSupportSearchEntries())
  ]
}

export const getGeneralWorkspaceSearchEntries = createLocalizedCatalog(() =>
  getGeneralWorkspaceSearchDescriptors().map(({ entry }) => entry)
)

const getGeneralWorkspaceSearchKeywordsByAnchor = createLocalizedCatalog(
  () =>
    new Map(
      getGeneralWorkspaceSearchDescriptors().map(({ sectionId, entry }) => [
        sectionId,
        entry.keywords
      ])
    )
)

export function getGeneralWorkspaceSettingKeywords(sectionId: string): string[] | undefined {
  return getGeneralWorkspaceSearchKeywordsByAnchor().get(sectionId)
}

export const getGeneralDestinationSearchEntries = createLocalizedCatalog(() =>
  (['folder', 'worktrees', 'open-in', 'editor'] as const).map((page) => ({
    title: getGeneralSubPageTitle(page, translate)
  }))
)

/** The card's own name and its old About name; a match on these shows every update row. */
export const getGeneralUpdatesTitleSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.general.about.title', 'Updates'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.orcaUpdates', 'Orca Updates'],
      ['settings.general.search.keywords.about', 'about'],
      ['settings.general.search.keywords.aboutTitle', 'About'],
      ['settings.general.search.keywords.update', 'update'],
      ['settings.general.search.keywords.version', 'version']
    ])
  }
])

export const getGeneralUpdatesHeadingSearchEntries = createLocalizedCatalog(() =>
  getGeneralUpdatesTitleSearchEntries().map((entry) => ({
    ...entry,
    keywords: searchKeywords([
      ...(entry.keywords ?? []),
      ['settings.general.search.keywords.star', 'star']
    ])
  }))
)

export function getGeneralUpdatesCardSearchEntries(
  options: GeneralUpdateSearchOptions = {}
): SettingsSearchEntry[] {
  return [
    ...(options.includeUpdatesHeading === false ? [] : getGeneralUpdatesHeadingSearchEntries()),
    ...getGeneralUpdateSearchEntries(options),
    ...(options.includeUpdatesHeading === false ? [] : getGeneralSupportSearchEntries())
  ]
}
