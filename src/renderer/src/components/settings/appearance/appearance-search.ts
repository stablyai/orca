import type { SettingsSearchEntry } from '../search/settings-search'
import { getTerminalAppearanceSearchEntries } from '../terminal/terminal-search'
import { getAppRailSearchEntry } from '../../app-rail/app-rail-search-entry'
import { getSidebarEntries, getWorkspaceCardLayoutEntry } from './appearance-sidebar-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { SHOW_UI_LANGUAGE_SETTING } from '@/i18n/supported-languages'
import { getStatusBarToggles } from './appearance-status-bar-search'
import { getUsagePercentageDisplayEntry } from './appearance-usage-percentage-search'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import { getMenuBarIconEntries } from './appearance-system-presence-search'
import { getReduceVisualEffectsEntries } from './appearance-reduce-visual-effects-search'
import { getAppIconEntries } from './appearance-app-icon-search'
import {
  getPluginIconThemeSearchEntry,
  getThemeEntries,
  getThemeSlotSearchEntries
} from './appearance-theme-slot-search'

export { getThemeEntries }

export const APPEARANCE_EDITOR_THEME_SETTING_ID = 'appearance-editor-theme'
export const APPEARANCE_DARK_EDITOR_THEME_SETTING_ID = 'appearance-editor-theme-dark'

export const getCodeEditorThemeEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    targetSectionId: APPEARANCE_EDITOR_THEME_SETTING_ID,
    title: translate('settings.appearance.editorTheme.title', 'Editor theme'),
    description: translate(
      'settings.appearance.editorTheme.description',
      'Code editor, diff and notebook colors, apart from the app theme.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.editorTheme.keyword.editor', 'editor'],
      ['settings.appearance.editorTheme.keyword.code', 'code'],
      ['settings.appearance.editorTheme.keyword.monaco', 'monaco', { englishOnly: true }],
      ['settings.appearance.editorTheme.keyword.syntax', 'syntax'],
      ['auto.components.settings.appearance.search.262fe1d24f', 'dark'],
      ['auto.components.settings.appearance.search.44d873fd18', 'light']
    ])
  },
  // Keep the generic command-palette entry above. Settings search can target either mode directly.
  {
    settingsSearchTargetId: APPEARANCE_EDITOR_THEME_SETTING_ID,
    title: translate('settings.appearance.editorTheme.light', 'Light editor theme')
  },
  {
    settingsSearchTargetId: APPEARANCE_DARK_EDITOR_THEME_SETTING_ID,
    title: translate('settings.appearance.editorTheme.dark', 'Dark editor theme')
  }
])

export const getLanguageEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.language.title', 'Language'),
    description: translate(
      'settings.appearance.language.description',
      'Choose the language used by the Orca interface.'
    ),
    keywords: [
      ...searchKeywords([
        ['settings.appearance.language.title', 'Language'],
        [
          'settings.appearance.language.description',
          'Choose the language used by the Orca interface.'
        ],
        ['settings.appearance.language.system', 'System'],
        ['settings.appearance.language.english', 'English'],
        ['settings.appearance.language.chinese', '中文（简体）'],
        ['settings.appearance.language.chineseTraditional', '繁體中文（台灣）'],
        ['settings.appearance.language.korean', '한국어'],
        ['settings.appearance.language.japanese', '日本語'],
        ['settings.appearance.language.spanish', 'Español'],
        ['settings.appearance.language.french', 'Français'],
        ['settings.appearance.language.portuguese', 'Português (Brasil)'],
        ['settings.appearance.language.russian', 'Русский'],
        ['settings.appearance.language.turkish', 'Türkçe'],
        ['settings.appearance.language.german', 'Deutsch']
      ]),
      // Index native language words in every locale so users can find their language from an unfamiliar UI.
      '语言',
      '語言',
      '언어',
      '言語',
      'Idioma',
      'Langue',
      'Язык',
      'Dil',
      'Sprache',
      ...searchKeywords([
        ['auto.components.settings.appearance.search.language.locale', 'locale'],
        ['auto.components.settings.appearance.search.language.i18n', 'i18n'],
        ['auto.components.settings.appearance.search.language.translation', 'translation']
      ])
    ]
  }
])

const getZoomEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.37e6b58b0e', 'UI zoom'),
    description: translate(
      'auto.components.settings.appearance.search.adddb91a3d',
      'Scale the entire application interface.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.3ae5de6101', 'zoom'],
      ['auto.components.settings.appearance.search.0952091186', 'scale'],
      ['auto.components.settings.appearance.search.0c83659f48', 'shortcut']
    ])
  }
])

export const getZoomEntries = () => (isWebClientLocation() ? [] : getZoomEntryCatalog())

export const getTypographyEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.aff6e6afdf', 'Interface font'),
    description: translate(
      'auto.components.settings.appearance.search.07c7c38fac',
      'Choose the font used by the Orca interface.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.24094af355', 'font'],
      ['auto.components.settings.appearance.search.a0e09aed9c', 'typeface'],
      ['auto.components.settings.appearance.search.8b36fb3f64', 'typography'],
      ['auto.components.settings.appearance.search.fab91464dd', 'ide'],
      ['auto.components.settings.appearance.search.1f2880a9d5', 'orca'],
      ['auto.components.settings.appearance.search.5095258df2', 'interface'],
      ['auto.components.settings.appearance.search.36e006efc1', 'app'],
      ['auto.components.settings.appearance.search.2f12e1aa3a', 'ui']
    ])
  }
])

export const getFollowSymlinkedDirectoriesEntry = (
  t: Translate = translate
): SettingsSearchEntry => ({
  title: t('settings.followSymlinkedDirectories', 'Follow symlinked directories'),
  description: t(
    'settings.followSymlinkedDirectoriesDescription',
    'Include linked folders in Quick Open and expand local links in File Explorer.'
  ),
  keywords: searchKeywords(
    [
      ['settings.followSymlinkedDirectoriesKeywords.symlink', 'symlink'],
      ['settings.followSymlinkedDirectoriesKeywords.linkedFolder', 'linked folder'],
      ['settings.followSymlinkedDirectoriesKeywords.quickOpen', 'quick open'],
      ['settings.followSymlinkedDirectoriesKeywords.fileExplorer', 'file explorer']
    ],
    t
  )
})

export const getFileExplorerExclusionsEntry = (t: Translate = translate): SettingsSearchEntry => ({
  title: t('settings.fileExplorerExclusions.title', 'Hide files and folders by pattern'),
  description: t(
    'settings.fileExplorerExclusions.description',
    'Hide matching entries in every workspace’s file tree. Search and Git are unaffected.'
  ),
  keywords: searchKeywords(
    [
      ['settings.fileExplorerExclusions.glob', 'glob'],
      ['settings.fileExplorerExclusions.exclude', 'exclude'],
      ['settings.followSymlinkedDirectoriesKeywords.fileExplorer', 'file explorer']
    ],
    t
  )
})

export const getLayoutEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'auto.components.settings.appearance.search.4af9002a0c',
      'Show Git-ignored files'
    ),
    description: translate(
      'auto.components.settings.appearance.search.7164edf71a',
      'Dim files matched by .gitignore in the file explorer.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.bce3ac317a', 'git'],
      ['auto.components.settings.appearance.search.08c86bf58e', 'gitignore'],
      ['auto.components.settings.appearance.search.9f2df826ac', 'ignored'],
      ['auto.components.settings.appearance.search.c1bca1885a', 'file explorer'],
      ['auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.appearance.search.648eeada79', 'hide']
    ])
  },
  getFollowSymlinkedDirectoriesEntry(),
  getFileExplorerExclusionsEntry()
])

export const getTitlebarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'auto.components.settings.appearance.search.fb2353b8dd',
      'App name in title bar'
    ),
    description: translate(
      'auto.components.settings.appearance.search.18b4c4c30b',
      'Show Orca in the titlebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.bed343b03e', 'titlebar'],
      ['auto.components.settings.appearance.search.1f2880a9d5', 'orca'],
      ['auto.components.settings.appearance.search.36e006efc1', 'app'],
      ['auto.components.settings.appearance.search.51f957ce39', 'name'],
      ['auto.components.settings.appearance.search.a895d0f938', 'brand']
    ])
  }
])

export function getTilingWindowModeEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('settings.appearance.tilingWindowMode.title', 'Tiling window manager mode'),
    description: t(
      'settings.appearance.tilingWindowMode.description',
      'Hide minimize and maximize controls and move tabs to the top. Use your window manager to move or resize Orca.'
    ),
    keywords: searchKeywords(
      [
        [
          'auto.components.settings.appearance.search.bed343b03e',
          'titlebar',
          { aliases: ['Linux', 'Hyprland', 'Sway', 'i3'] }
        ]
      ],
      t
    )
  }
}

/** Search entries for every Status Bar control, including the per-provider toggles. */
export const getStatusBarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  getUsagePercentageDisplayEntry(),
  getStatusBarUsageFormatEntry(),
  ...getStatusBarToggles().map(({ title, description, keywords }) => ({
    title,
    description,
    keywords
  }))
])

const getAppearanceSectionEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.AppearancePane.interfaceTitle', 'Interface')
  },
  {
    title: translate('auto.components.settings.AppearancePane.terminalTitle', 'Terminal')
  },
  {
    title: translate('auto.components.settings.AppearancePane.e90c5d745a', 'Window & sidebar'),
    description: translate(
      'auto.components.settings.AppearancePane.windowSidebarSummary',
      'Sidebar, status bar, and file explorer'
    )
  }
])

type AppearancePaneSearchOptions = {
  showDesktopThemeImports?: boolean
  showMenuBarIcon?: boolean
  showTilingWindowMode?: boolean
  showWorkspaceCardLayout?: boolean
  showPluginIconTheme?: boolean
}

export function getAppearancePaneSearchEntries(
  options: AppearancePaneSearchOptions = {}
): SettingsSearchEntry[] {
  return [
    ...getAppearanceSectionEntries(),
    ...getThemeEntries(),
    ...Object.values(getThemeSlotSearchEntries()),
    ...(options.showPluginIconTheme ? [getPluginIconThemeSearchEntry()] : []),
    ...getCodeEditorThemeEntries(),
    ...(SHOW_UI_LANGUAGE_SETTING ? getLanguageEntries() : []),
    ...getTypographyEntries(),
    ...getZoomEntries(),
    ...getTerminalAppearanceSearchEntries(options),
    ...getLayoutEntries(),
    ...getTitlebarEntries(),
    ...(options.showTilingWindowMode ? [getTilingWindowModeEntry()] : []),
    ...getReduceVisualEffectsEntries(),
    ...getStatusBarEntries(),
    ...getSidebarEntries(),
    getAppRailSearchEntry(),
    ...(options.showWorkspaceCardLayout ? [getWorkspaceCardLayoutEntry()] : []),
    ...getAppIconEntries(),
    ...getMenuBarIconEntries(options)
  ]
}
