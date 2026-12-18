import { usePluginTerminalThemes } from '@/store/plugins/appearance/plugin-themes'
import { withTerminalPluginPalettes } from '../../../../../../shared/terminal-themes/terminal-plugin-palettes'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { parseCustomTerminalThemeSelection } from '../../../../../../shared/terminal-themes/terminal-custom-themes'
import {
  terminalCustomThemeRemoval,
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../../shared/terminal-themes/terminal-theme-selection'
import type { TerminalCustomThemeRemoval } from '../../../../../../shared/terminal-themes/terminal-theme-selection'
import {
  hasTerminalColorOverrides,
  TERMINAL_COLOR_OVERRIDES_SETTING
} from '../../../../../../shared/terminal-themes/terminal-color-overrides'
import type { TerminalThemeSlot } from '../../../../../../shared/terminal-themes/terminal-color-overrides'
import {
  ColorField,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { ThemePicker } from './TerminalThemePicker'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { TERMINAL_THEME_MODE_SETTING_ID } from './terminal-theme-search'
import { TerminalSettingsPreview } from '../appearance/TerminalSettingsPreview'
import { WarpThemeImportButton } from './WarpThemeImportButton'
import { YamlThemeImportButton } from './YamlThemeImportButton'
import {
  getAvailableTerminalThemeOptions,
  resolveEffectiveTerminalAppearance
} from '@/lib/terminal/appearance/terminal-theme'
import type { TerminalThemeOption } from '@/lib/terminal/appearance/terminal-theme'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { UseWarpThemeImportReturn } from './useWarpThemeImport'

let lastEditedTerminalThemeTarget: TerminalThemeSlot | null = null

function rememberTerminalThemeTarget(target: TerminalThemeSlot): void {
  lastEditedTerminalThemeTarget = target
}

// Why a queue: the store applies a write only once it is acknowledged, so each delete or undo must
// read the list the previous one saved or a quick second delete would revive the first.
let customThemeWrites: Promise<void> = Promise.resolve()

function queueCustomThemeWrite(build: (settings: GlobalSettings) => Partial<GlobalSettings>): void {
  customThemeWrites = customThemeWrites.then(() => {
    const { settings, updateSettings } = useAppStore.getState()
    return settings ? updateSettings(build(settings)) : undefined
  })
}

function isCustomizedTheme(themeName: string, defaultThemeName: string): boolean {
  const trimmed = themeName.trim()
  return trimmed.length > 0 && trimmed !== defaultThemeName
}

function getInitialTerminalThemeTarget(
  settings: GlobalSettings,
  systemPrefersDark: boolean,
  preferredTarget?: TerminalThemeSlot
): TerminalThemeSlot {
  if (preferredTarget) {
    return preferredTarget
  }
  if (lastEditedTerminalThemeTarget) {
    return lastEditedTerminalThemeTarget
  }
  const customizedDark = isCustomizedTheme(settings.terminalThemeDark, DEFAULT_TERMINAL_THEME_DARK)
  const customizedLight = isCustomizedTheme(
    settings.terminalThemeLight,
    DEFAULT_TERMINAL_THEME_LIGHT
  )
  if (customizedDark !== customizedLight) {
    return customizedDark ? 'dark' : 'light'
  }
  // Default to the active terminal mode so selecting a theme applies immediately in system-light.
  return resolveEffectiveTerminalAppearance(settings, systemPrefersDark).mode
}

type TerminalThemeCatalogSectionProps = {
  settings: GlobalSettings
  systemPrefersDark: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
  previewFontFamily: string | null
  importedHighlightSignal: number
  warpThemes: UseWarpThemeImportReturn
  showThemeImport: boolean
  preferredTarget?: TerminalThemeSlot
  renderAdvancedContent?: (colorOverrideSlot: TerminalThemeSlot) => ReactNode
}

export function TerminalThemeCatalogSection({
  settings,
  systemPrefersDark,
  updateSettings,
  previewFontFamily,
  importedHighlightSignal,
  warpThemes,
  showThemeImport,
  preferredTarget,
  renderAdvancedContent
}: TerminalThemeCatalogSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [target, setTargetState] = useState<TerminalThemeSlot>(() =>
    getInitialTerminalThemeTarget(settings, systemPrefersDark, preferredTarget)
  )
  const setTarget = (nextTarget: TerminalThemeSlot): void => {
    rememberTerminalThemeTarget(nextTarget)
    setTargetState(nextTarget)
  }
  const pluginTerminalThemes = usePluginTerminalThemes()
  const themeOptions = getAvailableTerminalThemeOptions(settings, pluginTerminalThemes, t)
  const isLightTarget = target === 'light'
  const matchDarkMode = !settings.terminalUseSeparateLightTheme
  const lightModeMatchesDark = isLightTarget && matchDarkMode
  const showCustomControls = !lightModeMatchesDark
  // Light mode that matches dark paints the dark slot, so its overrides are the ones the preview shows.
  const advancedContent = renderAdvancedContent?.(lightModeMatchesDark ? 'dark' : target)
  const selectedTheme = isLightTarget ? settings.terminalThemeLight : settings.terminalThemeDark
  const deleteImportedTheme = (theme: TerminalThemeOption): void => {
    const themeId = parseCustomTerminalThemeSelection(theme.value)
    if (!themeId) {
      return
    }
    let removal: TerminalCustomThemeRemoval | null = null
    queueCustomThemeWrite((current) => {
      removal = terminalCustomThemeRemoval(current, themeId)
      return removal.updates
    })
    toast(
      t(
        'auto.components.settings.TerminalThemeSections.deleted_imported_theme',
        'Deleted "{{value0}}"',
        { value0: theme.label }
      ),
      {
        action: {
          label: t('auto.components.settings.TerminalThemeSections.undo', 'Undo'),
          onClick: () => queueCustomThemeWrite((current) => removal?.undo(current) ?? {})
        }
      }
    )
  }

  const pickerTitle = isLightTarget
    ? t('auto.components.settings.TerminalThemeSections.3d91303d0d', 'Light theme')
    : t('auto.components.settings.TerminalThemeSections.44a006ab99', 'Dark theme')
  const pickerDescription = isLightTarget
    ? t(
        'auto.components.settings.TerminalThemeSections.d56af60e6f',
        'Choose the theme used when Orca is in light mode.'
      )
    : t(
        'auto.components.settings.TerminalThemeSections.7add204bd5',
        'Choose the terminal theme used in dark mode.'
      )
  const dividerTitle = isLightTarget
    ? t('auto.components.settings.TerminalThemeSections.43afde3df7', 'Light divider color')
    : t('auto.components.settings.TerminalThemeSections.3a05b51211', 'Dark divider color')
  const dividerDescription = isLightTarget
    ? t(
        'auto.components.settings.TerminalThemeSections.5e0c24b5c8',
        'Controls the split divider line between panes in light mode.'
      )
    : t(
        'auto.components.settings.TerminalThemeSections.cbe56a0f79',
        'Controls the split divider line between panes in dark mode.'
      )

  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.TerminalThemeSections.a39d64fe4a', 'Terminal themes')}
      action={
        showThemeImport ? (
          <div className="flex flex-wrap items-center gap-2">
            <WarpThemeImportButton warpThemes={warpThemes} />
            <YamlThemeImportButton warpThemes={warpThemes} />
          </div>
        ) : null
      }
    >
      <SearchableSetting
        id={TERMINAL_THEME_MODE_SETTING_ID}
        title={t('auto.components.settings.TerminalThemeSections.2318e07c68', 'Theme mode')}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.0ce176909a', fallback: 'theme' },
            { key: 'auto.components.settings.terminal.search.f785374072', fallback: 'dark' },
            { key: 'auto.components.settings.terminal.search.411229c636', fallback: 'light' }
          ],
          t
        )}
        forceVisible
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t('auto.components.settings.TerminalThemeSections.2318e07c68', 'Theme mode')}
          </p>
          <SettingsSegmentedControl
            value={target}
            onChange={setTarget}
            ariaLabel={t(
              'auto.components.settings.TerminalThemeSections.target_aria',
              'Terminal theme mode'
            )}
            equalWidth
            options={[
              {
                value: 'dark',
                label: t('auto.components.settings.TerminalThemeSections.target_dark', 'Dark')
              },
              {
                value: 'light',
                label: t('auto.components.settings.TerminalThemeSections.target_light', 'Light')
              }
            ]}
          />
        </div>
      </SearchableSetting>

      {isLightTarget ? (
        <SearchableSetting
          title={t(
            'auto.components.settings.TerminalThemeSections.match_dark_mode',
            'Match dark mode'
          )}
          keywords={searchKeywords(
            [
              { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
              {
                key: 'auto.components.settings.terminal.search.da864e6cec',
                fallback: 'light mode'
              },
              { key: 'auto.components.settings.terminal.search.0ce176909a', fallback: 'theme' },
              {
                key: 'auto.components.settings.terminal.search.match_dark_mode_title',
                fallback: 'Match dark mode',
                aliases: ['match dark']
              }
            ],
            t
          )}
          forceVisible
        >
          <SettingsSwitchRow
            label={t(
              'auto.components.settings.TerminalThemeSections.match_dark_mode',
              'Match dark mode'
            )}
            description={t(
              'auto.components.settings.TerminalThemeSections.match_dark_mode_description',
              'Share the dark terminal theme and divider color in light mode.'
            )}
            checked={matchDarkMode}
            onChange={() =>
              // The legacy setting stores the inverse; the UI exposes the matching concept.
              updateSettings({
                terminalUseSeparateLightTheme: !settings.terminalUseSeparateLightTheme
              })
            }
          />
        </SearchableSetting>
      ) : null}

      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
          showCustomControls ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!showCustomControls}
        inert={!showCustomControls}
      >
        <div
          className={cn(
            'min-h-0 transition-[opacity,transform] duration-150 ease-out',
            showCustomControls
              ? 'translate-y-0 opacity-100'
              : 'pointer-events-none -translate-y-1 opacity-0'
          )}
        >
          <SearchableSetting
            title={pickerTitle}
            description={pickerDescription}
            keywords={searchKeywords(
              [
                {
                  key: 'auto.components.settings.terminal.search.f66a7cf715',
                  fallback: 'terminal'
                },
                { key: 'auto.components.settings.terminal.search.0ce176909a', fallback: 'theme' },
                { key: 'auto.components.settings.terminal.search.f785374072', fallback: 'dark' },
                { key: 'auto.components.settings.terminal.search.411229c636', fallback: 'light' },
                { key: 'auto.components.settings.terminal.search.7718d70356', fallback: 'preview' }
              ],
              t
            )}
            forceVisible
          >
            <ThemePicker
              label={pickerTitle}
              description={pickerDescription}
              selectedTheme={selectedTheme}
              themeOptions={themeOptions}
              onSelectTheme={(theme) => {
                rememberTerminalThemeTarget(target)
                // A selected theme must replace its slot's overrides or they mask the picker.
                updateSettings(
                  withTerminalPluginPalettes(
                    settings,
                    {
                      [isLightTarget ? 'terminalThemeLight' : 'terminalThemeDark']: theme,
                      ...(hasTerminalColorOverrides(settings, target)
                        ? { [TERMINAL_COLOR_OVERRIDES_SETTING[target]]: undefined }
                        : {})
                    },
                    pluginTerminalThemes
                  )
                )
              }}
              onDeleteImportedTheme={deleteImportedTheme}
              importedHighlightSignal={showCustomControls ? importedHighlightSignal : undefined}
            />
          </SearchableSetting>

          <SearchableSetting
            title={dividerTitle}
            description={dividerDescription}
            keywords={searchKeywords(
              [
                {
                  key: 'auto.components.settings.terminal.search.f66a7cf715',
                  fallback: 'terminal'
                },
                { key: 'auto.components.settings.terminal.search.781f49d942', fallback: 'divider' },
                { key: 'auto.components.settings.terminal.search.f785374072', fallback: 'dark' },
                { key: 'auto.components.settings.terminal.search.411229c636', fallback: 'light' },
                { key: 'auto.components.settings.terminal.search.674b7c8436', fallback: 'color' }
              ],
              t
            )}
            forceVisible
          >
            <ColorField
              label={dividerTitle}
              description={dividerDescription}
              value={
                isLightTarget
                  ? settings.terminalDividerColorLight
                  : settings.terminalDividerColorDark
              }
              fallback={isLightTarget ? '#d4d4d8' : '#3f3f46'}
              onChange={(value) =>
                updateSettings(
                  isLightTarget
                    ? { terminalDividerColorLight: value }
                    : { terminalDividerColorDark: value }
                )
              }
            />
          </SearchableSetting>
        </div>
      </div>

      {advancedContent}

      <div className="border-t border-border py-4">
        <TerminalSettingsPreview
          title={
            isLightTarget
              ? t('auto.components.settings.TerminalThemeSections.2a11e028ff', 'Light mode preview')
              : t('auto.components.settings.TerminalThemeSections.3ebb499929', 'Dark mode preview')
          }
          description={
            isLightTarget
              ? t(
                  'auto.components.settings.TerminalThemeSections.light_preview_description',
                  'Shows the effective light terminal appearance.'
                )
              : t(
                  'auto.components.settings.TerminalThemeSections.dark_preview_description',
                  'Shows the effective dark terminal appearance.'
                )
          }
          settings={settings}
          systemPrefersDark={systemPrefersDark}
          previewFontFamily={previewFontFamily}
          modeOverride={target}
        />
      </div>
    </SettingsGroupSubsection>
  )
}
