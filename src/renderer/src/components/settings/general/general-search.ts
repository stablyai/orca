import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getGeneralConfirmationSearchEntries } from './general-confirmations-search'
import { getGeneralSubPageTitle } from './general-sub-pages'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSearchDescriptors } from './general-workspace-search-descriptors'
import type { SettingsSearchEntry } from '../search/settings-search'
import { getGeneralEditorSearchEntries } from '../editor/general-editor-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords, translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getGeneralProjectRuntimeSearchEntries } from './project-runtime/general-project-runtime-search'
import { getGeneralSupportSearchEntries } from './general-support-search'
import {
  getAutomaticUpdatesSearchEntry,
  getCheckForUpdatesSearchEntry,
  getRemoteServerUpdatesSearchEntry,
  getUpdateDelaySearchEntry
} from '../updates/updates-search'
import { getDefaultWorktreeHostSearchEntry } from './default-worktree-host-search'

export { getGeneralWorkspaceSearchDescriptors }

export const getGeneralPreviewTabsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.general.previewTabs.title', 'Preview tabs'),
  description: translate(
    'settings.general.previewTabs.description',
    'Single-clicking a file reuses one preview tab until you edit or pin it.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.GeneralPane.editor_preview_tabs',
      'Reuse a preview tab when browsing files'
    ),
    ...translateSearchKeyword('auto.components.settings.general.search.preview', 'preview'),
    ...translateSearchKeyword('auto.components.settings.general.search.2a254b725e', 'tab'),
    ...translateSearchKeyword('auto.components.settings.general.search.e1ee631696', 'editor'),
    ...translateSearchKeyword('auto.components.settings.general.search.reuse', 'reuse'),
    ...translateSearchKeyword('auto.components.settings.general.search.replace', 'replace'),
    ...translateSearchKeyword('auto.components.settings.general.search.explorer', 'explorer'),
    ...translateSearchKeyword('auto.components.settings.general.search.italic', 'italic'),
    ...translateSearchKeyword('auto.components.settings.general.search.browsing', 'browsing')
  ]
}))

export const getGeneralNavigationSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.general.search.b180c1041b', 'Tab order'),
    description: translate(
      'auto.components.settings.general.search.e53d585ed6',
      'Recent or tab strip.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.tabs', 'tabs'),
      ...translateSearchKeyword(
        'auto.components.settings.general.search.ca812803ea',
        'recent tab order'
      ),
      ...translateSearchKeyword('auto.components.settings.general.search.2a254b725e', 'tab'),
      ...translateSearchKeyword('auto.components.settings.general.search.fe62b3f09f', 'ctrl'),
      ...translateSearchKeyword('auto.components.settings.general.search.750420dd9a', 'control'),
      ...translateSearchKeyword('auto.components.settings.general.search.54ba13831a', 'recent'),
      ...translateSearchKeyword('auto.components.settings.general.search.12ecc640a8', 'mru'),
      ...translateSearchKeyword('auto.components.settings.general.search.f8f0ac213a', 'sequential'),
      ...translateSearchKeyword('auto.components.settings.general.search.fb84767421', 'switch')
    ]
  },
  getGeneralPreviewTabsSearchEntry()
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
    keywords: [
      translate('auto.components.settings.general.search.327e3fa70d', 'Orca CLI'),
      ...translateSearchKeyword('settings.general.search.keywords.command_line', 'command line'),
      ...translateSearchKeyword('auto.components.settings.general.search.924a660a78', 'cli'),
      ...translateSearchKeyword('auto.components.settings.general.search.fb4f338a3d', 'path'),
      ...translateSearchKeyword('auto.components.settings.general.search.88d3df9ce9', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.general.search.dbeb1f348e', 'command'),
      ...translateSearchKeyword(
        'auto.components.settings.general.search.0a00691c06',
        'shell command'
      )
    ],
    cmdJKeywords: searchKeywords([
      { key: 'auto.components.settings.general.search.924a660a78', fallback: 'cli' },
      { key: 'auto.components.settings.general.search.fb4f338a3d', fallback: 'path' },
      { key: 'auto.components.settings.general.search.dbeb1f348e', fallback: 'command' },
      { key: 'auto.components.settings.general.search.0a00691c06', fallback: 'shell command' }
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
    keywords: [
      translate('auto.components.settings.general.search.2d9f7b42df', 'Agent skill'),
      ...translateSearchKeyword('auto.components.settings.general.search.bda108e66c', 'skill'),
      ...translateSearchKeyword('auto.components.settings.general.search.baa263d6d8', 'agents')
    ]
  }
])

type GeneralUpdateSearchOptions = {
  includeAutomaticUpdates?: boolean
  includeUpdateDelay?: boolean
  includeRemoteServerUpdates?: boolean
}

export function getGeneralUpdateSearchEntries(
  options: GeneralUpdateSearchOptions = {}
): SettingsSearchEntry[] {
  const includeAutomaticUpdates = options.includeAutomaticUpdates ?? !isWebClientLocation()
  const includeUpdateDelay = options.includeUpdateDelay ?? true
  const includeRemoteServerUpdates = options.includeRemoteServerUpdates === true
  return [
    ...(includeAutomaticUpdates ? [getAutomaticUpdatesSearchEntry()] : []),
    getCheckForUpdatesSearchEntry(),
    ...(includeUpdateDelay ? [getUpdateDelaySearchEntry()] : []),
    ...(includeRemoteServerUpdates ? [getRemoteServerUpdatesSearchEntry()] : [])
  ]
}

type GeneralPaneSearchOptions = GeneralUpdateSearchOptions & {
  includeProjectRuntime?: boolean
  includeDefaultWorktreeHost?: boolean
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
    ...Object.values(getGeneralConfirmationSearchEntries()),
    ...getGeneralDestinationSearchEntries(),
    ...(options.includeProjectRuntime === false ? [] : getGeneralProjectRuntimeSearchEntries()),
    ...getGeneralEditorSearchEntries(),
    ...getGeneralCliSearchEntries(),
    ...getGeneralUpdateSearchEntries(options),
    ...getGeneralSupportSearchEntries()
  ]
}

export const getGeneralWorkspaceSearchEntries = createLocalizedCatalog(() =>
  getGeneralWorkspaceSearchDescriptors().map(({ entry }) => entry)
)

export const getAutoCloseSetupTerminalSearchEntries = createLocalizedCatalog(() =>
  getGeneralWorkspaceSearchDescriptors()
    .filter(({ sectionId }) => sectionId === GENERAL_SETTING_ANCHORS.autoCloseSetupTerminal)
    .map(({ entry }) => entry)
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
export const getGeneralDestinationSearchEntries = createLocalizedCatalog(() => [
  ...(['folder', 'worktrees', 'open-in', 'editor'] as const).map((page) => ({
    title: getGeneralSubPageTitle(page, translate)
  })),
  ...getGeneralUpdatesHeadingSearchEntries()
])

/** The card's own name and its old About name; a match on these shows every update row. */
export const getGeneralUpdatesTitleSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.general.about.title', 'Orca Updates'),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.about', 'about'),
      ...translateSearchKeyword('settings.general.search.keywords.aboutTitle', 'About'),
      ...translateSearchKeyword('settings.general.search.keywords.update', 'update'),
      ...translateSearchKeyword('settings.general.search.keywords.version', 'version')
    ]
  }
])

export const getGeneralUpdatesHeadingSearchEntries = createLocalizedCatalog(() =>
  getGeneralUpdatesTitleSearchEntries().map((entry) => ({
    ...entry,
    keywords: [
      ...(entry.keywords ?? []),
      ...translateSearchKeyword('settings.general.search.keywords.star', 'star')
    ]
  }))
)

export function getGeneralUpdatesCardSearchEntries(
  options?: GeneralUpdateSearchOptions
): SettingsSearchEntry[] {
  return [
    ...getGeneralUpdatesHeadingSearchEntries(),
    ...getGeneralUpdateSearchEntries(options),
    ...getGeneralSupportSearchEntries()
  ]
}
