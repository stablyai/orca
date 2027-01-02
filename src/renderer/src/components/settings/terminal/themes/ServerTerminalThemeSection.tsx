import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useMemo, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readHostOwnedSetting, type HostOwnedSettings } from '#shared/settings/host-owned-settings'
import type { TerminalThemeSlot } from '#shared/terminal-themes/terminal-color-overrides'
import { TERMINAL_THEME_CATALOG } from '#shared/terminal-themes/terminal-theme-catalog'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '#shared/terminal-themes/terminal-theme-defaults'
import { getAvailableTerminalThemeOptions } from '@/lib/terminal/appearance/terminal-theme'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { SettingsHostScopeUnavailableNotice } from '../../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useServerSettingValue,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import {
  FoldingThemeControls,
  MatchDarkModeSetting,
  TerminalThemeModeSetting,
  TerminalThemePickerSetting,
  TerminalThemePreview
} from './TerminalThemeControls'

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

      <TerminalThemeModeSetting target={target} onTargetChange={setTarget} />

      {isLightTarget ? (
        <MatchDarkModeSetting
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
      ) : null}

      <FoldingThemeControls open={showThemePicker}>
        <TerminalThemePickerSetting
          target={target}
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
      </FoldingThemeControls>

      {previewSettings ? (
        <div className="border-t border-border py-4">
          <TerminalThemePreview
            target={target}
            settings={previewSettings}
            systemPrefersDark={systemPrefersDark}
            previewFontFamily={previewFontFamily}
          />
        </div>
      ) : null}
    </SettingsGroupSubsection>
  )
}
