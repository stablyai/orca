import { useMemo, useState } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  readHostOwnedSetting,
  type HostOwnedSettings
} from '../../../../../../shared/settings/host-owned-settings'
import type { TerminalThemeSlot } from '../../../../../../shared/terminal-themes/terminal-color-overrides'
import { TERMINAL_THEME_CATALOG } from '../../../../../../shared/terminal-themes/terminal-theme-catalog'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../../shared/terminal-themes/terminal-theme-defaults'
import { getAvailableTerminalThemeOptions } from '@/lib/terminal/appearance/terminal-theme'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import {
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { SettingsHostScopeUnavailableNotice } from '../../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSettingsReply
} from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { TerminalSettingsPreview } from '../appearance/TerminalSettingsPreview'
import { ThemePicker } from './TerminalThemePicker'
import { TERMINAL_THEME_MODE_SETTING_ID } from './terminal-theme-search'

type HostTerminalThemeSettings = Pick<
  HostOwnedSettings,
  'terminalThemeDark' | 'terminalThemeLight' | 'terminalUseSeparateLightTheme'
>

function readHostTerminalThemes(
  settings: HostSettingsReply
): HostTerminalThemeSettings | undefined {
  const terminalThemeDark = readHostOwnedSetting(settings, 'terminalThemeDark')
  const terminalThemeLight = readHostOwnedSetting(settings, 'terminalThemeLight')
  const terminalUseSeparateLightTheme = readHostOwnedSetting(
    settings,
    'terminalUseSeparateLightTheme'
  )
  if (
    terminalThemeDark === undefined ||
    terminalThemeLight === undefined ||
    terminalUseSeparateLightTheme === undefined
  ) {
    return undefined
  }
  return { terminalThemeDark, terminalThemeLight, terminalUseSeparateLightTheme }
}

const EMPTY_SERVER_THEME_LOOKUP: Pick<
  GlobalSettings,
  'terminalCustomThemes' | 'terminalPluginPalettes'
> = {
  terminalCustomThemes: [],
  terminalPluginPalettes: []
}

type ServerTerminalThemeSectionProps = {
  hostScope: SettingsHostScope
  /** Local typography/cursor settings used only to render the sample preview; never written. */
  settings: GlobalSettings
  systemPrefersDark: boolean
  previewFontFamily: string | null
  preferredTarget?: TerminalThemeSlot
}

/** Terminal theme controls scoped to a selected remote host via settings.get / settings.update. */
export function ServerTerminalThemeSection({
  hostScope,
  settings,
  systemPrefersDark,
  previewFontFamily,
  preferredTarget
}: ServerTerminalThemeSectionProps): React.JSX.Element {
  const t = useTranslate()
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const hostLabel = useSettingsHostLabel(hostScope.target)
  // Default to dark: headless servers treat `system` as dark, so Dark is the active phone palette.
  const [target, setTarget] = useState<TerminalThemeSlot>(() => preferredTarget ?? 'dark')
  const { setting, update, retry } = useServerSettingValue({
    environmentId: hostScope.available ? environmentId : null,
    read: readHostTerminalThemes,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const values = setting.state === 'ready' ? setting.value : null
  const ready = hostScope.available && values !== null
  const isLightTarget = target === 'light'
  const matchDarkMode = values ? !values.terminalUseSeparateLightTheme : false
  const showThemePicker = !isLightTarget || !matchDarkMode
  const selectedTheme = values
    ? (isLightTarget ? values.terminalThemeLight : values.terminalThemeDark) ||
      (isLightTarget ? DEFAULT_TERMINAL_THEME_LIGHT : DEFAULT_TERMINAL_THEME_DARK)
    : ''

  const builtinThemeOptions = useMemo(
    () => getAvailableTerminalThemeOptions(EMPTY_SERVER_THEME_LOOKUP, [], t),
    [t]
  )
  const themeOptions = useMemo(() => {
    if (!selectedTheme || builtinThemeOptions.some((option) => option.value === selectedTheme)) {
      return builtinThemeOptions
    }
    // Preserve a custom, plugin, or newer-host theme ID saved on the server without clobbering it.
    return [
      {
        value: selectedTheme,
        label: selectedTheme,
        group: 'built-in' as const,
        previewTheme: null
      },
      ...builtinThemeOptions
    ]
  }, [builtinThemeOptions, selectedTheme])

  const title = t('auto.components.settings.TerminalThemeSections.a39d64fe4a', 'Terminal themes')
  if (!hostScope.available) {
    return (
      <SettingsGroupSubsection title={title}>
        <div className="py-2">
          <SettingsHostScopeUnavailableNotice />
        </div>
      </SettingsGroupSubsection>
    )
  }

  const description =
    setting.state === 'unsupported'
      ? getHostSettingUnsupportedNote(hostLabel, t)
      : t(
          'components.settings.terminalThemes.serverDescription',
          'Terminal themes used by {{host}} for phones and headless terminals.',
          { host: hostLabel }
        )

  const pickerTitle = isLightTarget
    ? t('auto.components.settings.TerminalThemeSections.3d91303d0d', 'Light theme')
    : t('auto.components.settings.TerminalThemeSections.44a006ab99', 'Dark theme')
  const pickerDescription = isLightTarget
    ? t(
        'auto.components.settings.TerminalThemeSections.d56af60e6f',
        'Choose the theme used when Quibo is in light mode.'
      )
    : t(
        'auto.components.settings.TerminalThemeSections.7add204bd5',
        'Choose the terminal theme used in dark mode.'
      )

  const effectivePreviewThemeName = values
    ? isLightTarget && values.terminalUseSeparateLightTheme
      ? values.terminalThemeLight || DEFAULT_TERMINAL_THEME_LIGHT
      : values.terminalThemeDark || DEFAULT_TERMINAL_THEME_DARK
    : ''
  // Skip previewing custom, plugin, or newer-host IDs we cannot resolve locally instead of showing a substituted default palette.
  const previewSettings: GlobalSettings | null =
    values && Object.hasOwn(TERMINAL_THEME_CATALOG, effectivePreviewThemeName)
      ? {
          ...settings,
          terminalThemeDark: values.terminalThemeDark,
          terminalThemeLight: values.terminalThemeLight,
          terminalUseSeparateLightTheme: values.terminalUseSeparateLightTheme,
          terminalCustomThemes: [],
          terminalPluginPalettes: [],
          terminalColorOverrides: undefined,
          terminalColorOverridesLight: undefined,
          terminalBackgroundOpacity: undefined,
          terminalCursorOpacity: undefined,
          terminalMinimumContrastRatio: undefined
        }
      : null

  return (
    <SettingsGroupSubsection title={title} description={description}>
      {setting.state === 'error' ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 py-2 text-xs text-muted-foreground"
        >
          <span>
            {t(
              'components.settings.terminalThemes.serverLoadFailed',
              "Couldn't load terminal themes from {{host}}.",
              { host: hostLabel }
            )}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            {t('components.settings.terminalThemes.retry', 'Try again')}
          </Button>
        </div>
      ) : null}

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
            // Theme-only copy: the host's setting does not reach desktop pane dividers.
            description={t(
              'auto.components.settings.TerminalThemeSections.match_dark_mode_theme_description',
              'Share the dark terminal theme in light mode.'
            )}
            checked={matchDarkMode}
            disabled={!ready}
            onChange={() => {
              if (!values) {
                return
              }
              const nextSeparate = !values.terminalUseSeparateLightTheme
              void update(
                { terminalUseSeparateLightTheme: nextSeparate },
                { ...values, terminalUseSeparateLightTheme: nextSeparate }
              )
            }}
          />
        </SearchableSetting>
      ) : null}

      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
          showThemePicker ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!showThemePicker}
        inert={!showThemePicker}
      >
        <div
          className={cn(
            'min-h-0 transition-[opacity,transform] duration-150 ease-out',
            showThemePicker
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
              disabled={!ready}
              onSelectTheme={(theme) => {
                if (!values) {
                  return
                }
                const key = isLightTarget ? 'terminalThemeLight' : 'terminalThemeDark'
                void update({ [key]: theme }, { ...values, [key]: theme })
              }}
            />
          </SearchableSetting>
        </div>
      </div>

      {previewSettings ? (
        <div className="border-t border-border py-4">
          <TerminalSettingsPreview
            title={
              isLightTarget
                ? t(
                    'auto.components.settings.TerminalThemeSections.2a11e028ff',
                    'Light mode preview'
                  )
                : t(
                    'auto.components.settings.TerminalThemeSections.3ebb499929',
                    'Dark mode preview'
                  )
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
            settings={previewSettings}
            systemPrefersDark={systemPrefersDark}
            previewFontFamily={previewFontFamily}
            modeOverride={target}
          />
        </div>
      ) : null}
    </SettingsGroupSubsection>
  )
}
