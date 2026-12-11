import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { browserColorProbe } from '@/app-shell/appearance/plugin-theme-tokens'
import {
  nativeChatCustomBackground,
  resolveNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { mix } from '../../../../../../shared/color/rgba-contrast'
import { isTerminalBackgroundLight } from '../../../../../../shared/terminal-themes/terminal-title-contrast'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { Input } from '../../../ui/input'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { chatTerminalControlledHint, getChatAppearanceEntriesByKey } from './chat-appearance-search'

/** The theme's own chat canvas as hex, so the empty field shows what it falls back to. */
function themeChatCanvasHex(dark: boolean): string {
  const fallback = dark ? '#000000' : '#ffffff'
  if (typeof document === 'undefined') {
    return fallback
  }
  // Why these tokens: a chosen color only sets --chat-background-override and --chat-canvas-lift,
  // so the theme's canvas reads the same before and after the paint effect runs.
  const styles = getComputedStyle(document.documentElement)
  const background = browserColorProbe(styles.getPropertyValue('--background').trim())
  const foreground = browserColorProbe(styles.getPropertyValue('--foreground').trim())
  const lift = Number.parseFloat(styles.getPropertyValue('--chat-canvas-mix'))
  if (!background || !foreground) {
    return fallback
  }
  const canvas = mix(foreground, background, Number.isFinite(lift) ? lift : 0)
  return `#${canvas
    .slice(0, 3)
    .map((channel) => Math.round(channel).toString(16).padStart(2, '0'))
    .join('')}`
}

export function ChatBackgroundSetting({
  settings,
  onChange,
  forceVisible
}: {
  settings: GlobalSettings
  onChange: (updates: NativeChatAppearanceSettings) => void
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const dark = useDocumentDarkTheme()
  const appearance = resolveNativeChatAppearanceSettings(settings.nativeChatAppearance)
  const entry = getChatAppearanceEntriesByKey(undefined, t).background
  const slot = dark ? 'backgroundDark' : 'backgroundLight'
  const value = appearance[slot]
  const painted = nativeChatCustomBackground(appearance, dark ? 'dark' : 'light')
  const fallback = themeChatCanvasHex(dark)
  const mismatched = painted !== undefined && isTerminalBackgroundLight(painted) === dark
  const description = appearance.matchTerminalInterface
    ? chatTerminalControlledHint(t)
    : mismatched
      ? dark
        ? t(
            'settings.appearance.chat.backgroundTooLightForDark',
            'This is a light color, so chat text may be hard to read in dark mode.'
          )
        : t(
            'settings.appearance.chat.backgroundTooDarkForLight',
            'This is a dark color, so chat text may be hard to read in light mode.'
          )
      : dark
        ? t(
            'settings.appearance.chat.backgroundDarkDescription',
            'Dark mode. Leave it empty to use your theme. Light mode keeps its own color.'
          )
        : t(
            'settings.appearance.chat.backgroundLightDescription',
            'Light mode. Leave it empty to use your theme. Dark mode keeps its own color.'
          )

  return (
    <SearchableSetting id={entry.targetSectionId} {...entry} forceVisible={forceVisible}>
      <SettingsRow
        label={entry.title}
        description={description}
        control={
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={entry.title}
              value={painted ?? fallback}
              onChange={(event) => onChange({ [slot]: event.target.value })}
              className="h-8 w-10 rounded-md border border-input bg-transparent p-1"
            />
            <Input
              aria-label={entry.title}
              value={value}
              onChange={(event) => onChange({ [slot]: event.target.value })}
              placeholder={fallback}
              className="w-28 text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!value}
              onClick={() => onChange({ [slot]: '' })}
            >
              {t('settings.appearance.chat.backgroundUseTheme', 'Use theme')}
            </Button>
          </div>
        }
      />
    </SearchableSetting>
  )
}
