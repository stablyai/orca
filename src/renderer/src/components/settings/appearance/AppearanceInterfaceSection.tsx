import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { UIZoomControl } from './UIZoomControl'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { ReduceVisualEffectsSetting } from './ReduceVisualEffectsSetting'
import { getReduceVisualEffectsEntries } from './appearance-reduce-visual-effects-search'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { ShortcutHintList } from './AppearanceShortcutHintList'
import { AppFontFamilyControl } from './fonts/AppFontFamilyControl'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  APPEARANCE_EDITOR_THEME_SETTING_ID,
  getCodeEditorThemeEntries,
  getThemeEntries,
  getTitlebarEntries,
  getTypographyEntries,
  getZoomEntries
} from './appearance-search'
import {
  getMenuBarIconEntries,
  getSystemTrayEntries,
  getTrayAgentPanelEntries
} from './appearance-system-presence-search'
import { SHOW_UI_LANGUAGE_SETTING } from '@/i18n/supported-languages'
import { useTranslate } from '@/i18n/use-translate'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import {
  getPluginIconThemeSearchEntry,
  getThemeSlotSearchEntries
} from './appearance-theme-slot-search'
import {
  AppearanceThemeControl,
  AppearanceThemeSlotSelect,
  CodeEditorThemeSelect
} from './themes/AppearanceThemeControl'
import { useIconThemePickerLabels } from './use-appearance-picker-labels'
import { AppearanceLanguageSetting } from './AppearanceLanguageSetting'

type AppearanceInterfaceSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  applyTheme: (theme: 'system' | 'dark' | 'light') => void
  fontSuggestions: string[]
  isDesktopMac: boolean
  supportsSystemTray: boolean
  /** Only the Windows tray opens the agents panel. */
  isDesktopWindows: boolean
  onRequestFontSuggestions?: () => void
  forceVisiblePrimary?: boolean
}

export function AppearanceInterfaceSection({
  settings,
  updateSettings,
  applyTheme,
  fontSuggestions,
  isDesktopMac,
  supportsSystemTray,
  isDesktopWindows,
  onRequestFontSuggestions,
  forceVisiblePrimary = false
}: AppearanceInterfaceSectionProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const iconThemes = useIconThemePickerLabels()
  const pluginIconThemes = iconThemes.themes
  const themeSlots = [
    {
      base: 'light' as const,
      title: t('auto.components.settings.AppearanceInterfaceSection.lightTheme', 'Light theme')
    },
    {
      base: 'dark' as const,
      title: t('auto.components.settings.AppearanceInterfaceSection.darkTheme', 'Dark theme')
    }
  ]
  const editorThemeEntry = getCodeEditorThemeEntries()[0]
  const editorThemeSlots = [
    {
      base: 'light' as const,
      title: t('settings.appearance.editorTheme.light', 'Light editor theme'),
      description: t(
        'settings.appearance.editorTheme.lightDescription',
        'Editor, diff and notebook colors in light mode.'
      )
    },
    {
      base: 'dark' as const,
      title: t('settings.appearance.editorTheme.dark', 'Dark editor theme'),
      description: t(
        'settings.appearance.editorTheme.darkDescription',
        'Editor, diff and notebook colors in dark mode.'
      )
    }
  ]
  const iconThemeTitle = t(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.title',
    'Icon theme'
  )
  const isSearching = normalizeSettingsSearchQuery(searchQuery).length > 0
  const zoomInKeyCombos = useShortcutKeyComboDetails('zoom.in')
  const zoomOutKeyCombos = useShortcutKeyComboDetails('zoom.out')
  const [menuBarIconEntry, menuBarAgentPanelEntry] = getMenuBarIconEntries({
    showMenuBarIcon: true
  })
  const systemTrayEntry = getSystemTrayEntries({ showSystemTray: true })[0]
  const trayAgentPanelEntry = getTrayAgentPanelEntries({ showTrayAgentPanel: true })[0]
  const themeEntry = getThemeEntries()[0]
  const themeSlotEntries = getThemeSlotSearchEntries()
  const pluginIconThemeEntry = getPluginIconThemeSearchEntry()
  const themeLabel = t('auto.components.settings.AppearancePane.932ff1fbff', 'Theme')
  const titlebarEntry = getTitlebarEntries()[0]
  const typographyEntry = getTypographyEntries()[0]
  const zoomEntry = getZoomEntries()[0]
  const reduceVisualEffectsEntry = getReduceVisualEffectsEntries()[0]
  const advancedEntries = [
    ...getTitlebarEntries(),
    ...getReduceVisualEffectsEntries(),
    ...getSystemTrayEntries({ showSystemTray: supportsSystemTray }),
    ...getTrayAgentPanelEntries({ showTrayAgentPanel: isDesktopWindows }),
    ...getMenuBarIconEntries({ showMenuBarIcon: isDesktopMac })
  ]
  const showAdvanced = !isSearching || matchesSettingsSearch(searchQuery, advancedEntries)

  return (
    <>
      <SearchableSetting
        title={themeLabel}
        description={themeEntry?.description}
        keywords={themeEntry?.keywords}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={themeLabel}
          control={
            <AppearanceThemeControl
              label={themeLabel}
              settings={settings}
              updateSettings={updateSettings}
              applyTheme={applyTheme}
            />
          }
        />
      </SearchableSetting>

      {themeSlots.map((slot) => (
        <SearchableSetting
          key={slot.base}
          title={slot.title}
          description={t(
            'auto.components.settings.AppearanceInterfaceSection.themeSlot.description',
            'App colors for this mode.'
          )}
          keywords={themeSlotEntries[slot.base].keywords}
          forceVisible={forceVisiblePrimary}
        >
          <SettingsRow
            label={slot.title}
            control={
              <AppearanceThemeSlotSelect
                base={slot.base}
                label={slot.title}
                settings={settings}
                updateSettings={updateSettings}
              />
            }
          />
        </SearchableSetting>
      ))}

      {editorThemeSlots.map((slot) => (
        <SearchableSetting
          key={slot.base}
          // The light row comes first, so it stands for both editor theme rows.
          id={slot.base === 'light' ? APPEARANCE_EDITOR_THEME_SETTING_ID : undefined}
          title={slot.title}
          description={editorThemeEntry?.description}
          keywords={editorThemeEntry?.keywords ?? []}
          forceVisible={forceVisiblePrimary}
        >
          <SettingsRow
            label={slot.title}
            description={slot.description}
            control={
              <CodeEditorThemeSelect
                base={slot.base}
                label={slot.title}
                settings={settings}
                updateSettings={updateSettings}
              />
            }
          />
        </SearchableSetting>
      ))}

      {pluginIconThemes.length > 0 ? (
        <SearchableSetting
          title={iconThemeTitle}
          description={t(
            'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.description',
            'File and folder icons from an enabled plugin.'
          )}
          keywords={pluginIconThemeEntry.keywords}
          forceVisible={forceVisiblePrimary}
        >
          <SettingsRow
            label={iconThemeTitle}
            control={
              <SettingsSearchableSelect
                ariaLabel={iconThemeTitle}
                value={
                  pluginIconThemes.find((theme) => theme.id === settings.pluginIconTheme)?.id ??
                  'built-in'
                }
                onValueChange={(value) =>
                  updateSettings({
                    pluginIconTheme:
                      pluginIconThemes.find((theme) => theme.id === value)?.id ?? null
                  })
                }
                searchPlaceholder={t(
                  'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.search',
                  'Search icon themes…'
                )}
                groups={[
                  {
                    key: 'icon-themes',
                    options: [
                      { value: 'built-in', label: iconThemes.builtIn },
                      ...pluginIconThemes.map((theme) => ({
                        value: theme.id,
                        label: iconThemes.labels.get(theme.id) ?? theme.label
                      }))
                    ]
                  }
                ]}
              />
            }
          />
        </SearchableSetting>
      ) : null}

      {SHOW_UI_LANGUAGE_SETTING ? (
        <AppearanceLanguageSetting
          uiLanguage={settings.uiLanguage}
          forceVisible={forceVisiblePrimary}
        />
      ) : null}

      {/* getZoomEntries is empty in paired browsers, where UI zoom is desktop-only. */}
      {zoomEntry ? (
        <SearchableSetting
          title={t('auto.components.settings.AppearancePane.173edfb768', 'UI zoom')}
          description={zoomEntry.description}
          keywords={zoomEntry.keywords}
          forceVisible={forceVisiblePrimary}
        >
          <SettingsRow
            label={t('auto.components.settings.AppearancePane.173edfb768', 'UI zoom')}
            // Explain the shortcut and terminal exception; the zoom buttons already explain scaling.
            description={
              <>
                <ShortcutHintList combos={zoomInKeyCombos} /> /{' '}
                <ShortcutHintList combos={zoomOutKeyCombos} />{' '}
                {t(
                  'auto.components.settings.AppearancePane.ef89200c1f',
                  'when not in a terminal pane.'
                )}
              </>
            }
            control={<UIZoomControl />}
          />
        </SearchableSetting>
      ) : null}

      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.657a7230a2', 'Interface font')}
        description={typographyEntry?.description}
        keywords={typographyEntry?.keywords}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={t('auto.components.settings.AppearancePane.657a7230a2', 'Interface font')}
          control={
            <AppFontFamilyControl
              value={settings.appFontFamily}
              suggestions={fontSuggestions}
              updateSettings={updateSettings}
              onRequestSuggestions={onRequestFontSuggestions}
            />
          }
        />
      </SearchableSetting>

      {showAdvanced ? (
        <SettingsGroupDisclosure>
          <SearchableSetting
            title={t('auto.components.settings.AppearancePane.8063dd3b6b', 'App name in title bar')}
            description={titlebarEntry?.description}
            keywords={titlebarEntry?.keywords}
          >
            <SettingsSwitchRow
              label={t(
                'auto.components.settings.AppearancePane.8063dd3b6b',
                'App name in title bar'
              )}
              checked={settings.showTitlebarAppName}
              onChange={() =>
                updateSettings({ showTitlebarAppName: !settings.showTitlebarAppName })
              }
            />
          </SearchableSetting>

          <ReduceVisualEffectsSetting
            entry={reduceVisualEffectsEntry}
            enabled={settings.reduceVisualEffects === true}
            updateSettings={updateSettings}
          />

          {supportsSystemTray ? (
            <SearchableSetting
              title={t(
                'auto.components.settings.AppearancePane.95a5581f66',
                'Minimize to tray on close'
              )}
              description={systemTrayEntry?.description}
              keywords={systemTrayEntry?.keywords}
            >
              <SettingsSwitchRow
                label={t(
                  'auto.components.settings.AppearancePane.95a5581f66',
                  'Minimize to tray on close'
                )}
                // Explain the non-obvious platform restriction and keep-running consequence.
                description={t(
                  'auto.components.settings.AppearancePane.b707773a0d',
                  'Close the window to keep Orca running in the tray. On Linux without a detected tray, Orca minimizes.'
                )}
                checked={settings.minimizeToTrayOnClose === true}
                onChange={() =>
                  updateSettings({ minimizeToTrayOnClose: !settings.minimizeToTrayOnClose })
                }
              />
            </SearchableSetting>
          ) : null}

          {isDesktopWindows ? (
            <SearchableSetting
              title={t('settings.appearance.trayAgentPanel.title', 'Show agents from tray icon')}
              description={trayAgentPanelEntry?.description}
              keywords={trayAgentPanelEntry?.keywords}
            >
              <SettingsSwitchRow
                label={t('settings.appearance.trayAgentPanel.title', 'Show agents from tray icon')}
                description={t(
                  'settings.appearance.trayAgentPanel.description',
                  'Click the tray icon to see running agents by project and worktree. Double-click to open Orca. Right-click for the menu.'
                )}
                // Off by default: on Windows a click on the tray icon already brings Orca back.
                checked={settings.showTrayAgentPanel === true}
                onChange={() =>
                  updateSettings({ showTrayAgentPanel: settings.showTrayAgentPanel !== true })
                }
              />
            </SearchableSetting>
          ) : null}

          {isDesktopMac ? (
            <SearchableSetting
              title={t('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon')}
              description={menuBarIconEntry?.description}
              keywords={menuBarIconEntry?.keywords}
            >
              <SettingsSwitchRow
                label={t('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon')}
                // Hiding the status item preserves Dock activation and close-keeps-running behavior.
                description={t(
                  'settings.appearance.menuBarIcon.description',
                  'Access Orca and check activity from the macOS menu bar.'
                )}
                checked={settings.showMenuBarIcon !== false}
                onChange={() =>
                  updateSettings({ showMenuBarIcon: settings.showMenuBarIcon === false })
                }
              />
            </SearchableSetting>
          ) : null}

          {isDesktopMac ? (
            <SearchableSetting
              title={t(
                'settings.appearance.menuBarAgentPanel.title',
                'Show agents from menu bar icon'
              )}
              description={menuBarAgentPanelEntry?.description}
              keywords={menuBarAgentPanelEntry?.keywords}
            >
              <SettingsSwitchRow
                label={t(
                  'settings.appearance.menuBarAgentPanel.title',
                  'Show agents from menu bar icon'
                )}
                description={t(
                  'settings.appearance.menuBarAgentPanel.description',
                  'Click the menu bar icon to see running agents by project and worktree. Right-click for the menu.'
                )}
                // The panel opens from the icon, so it has nothing to attach to while the icon is hidden.
                disabled={settings.showMenuBarIcon === false}
                checked={settings.showMenuBarAgentPanel !== false}
                onChange={() =>
                  updateSettings({
                    showMenuBarAgentPanel: settings.showMenuBarAgentPanel === false
                  })
                }
              />
            </SearchableSetting>
          ) : null}
        </SettingsGroupDisclosure>
      ) : null}
    </>
  )
}
