import { toast } from 'sonner'
import { resolveDocumentTheme } from '@/app-shell/appearance/document-theme'
import { getSettingsTitleTargetId } from '@/components/settings/section-layout/settings-target-highlight'
import { readPrefersReducedTransparency } from '@/hooks/theme/use-reduce-visual-effects'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type { PluginThemeRegistration } from '#shared/plugins/artifacts/plugin-theme-artifact'
import { tolerantPluginThemeBackgroundRegistration } from '#shared/plugins/artifacts/plugin-theme-background'

const SEEN_KEY = 'orca.themeWallpaperHintSeen.v1'

export function takeWallpaperHint(theme: PluginThemeRegistration | undefined) {
  const { settings } = useAppStore.getState()
  if (
    !theme?.background ||
    !settings ||
    (theme.base === 'dark') !== resolveDocumentTheme(settings.theme) ||
    (theme.base === 'dark' ? settings.pluginAppThemeDark : settings.pluginAppThemeLight) !==
      theme.id ||
    (settings.terminalBackgroundOpacity ?? 1) < 1 ||
    settings.reduceVisualEffects ||
    readPrefersReducedTransparency()
  ) {
    return
  }
  const background = tolerantPluginThemeBackgroundRegistration.parse(theme.background)
  if (!background || background.opacity === 0) {
    return
  }
  try {
    if (window.localStorage.getItem(SEEN_KEY)) {
      return
    }
    window.localStorage.setItem(SEEN_KEY, 'true')
  } catch {
    // Skip the hint when we can't keep it from repeating.
    return
  }

  const label = translate(
    'auto.components.settings.TerminalWindowSection.e80b782206',
    'Background opacity'
  )
  return {
    description: translate(
      'plugins.themes.wallpaperHint',
      'Lower the background opacity to see this theme’s wallpaper in terminals and chats.'
    ),
    action: {
      label,
      onClick: () => {
        const store = useAppStore.getState()
        store.openSettingsTarget({
          pane: 'appearance',
          repoId: null,
          hostScope: { kind: 'local' },
          sectionId: getSettingsTitleTargetId(label)
        })
        store.openSettingsPage()
      }
    }
  }
}

export function showWallpaperHint(theme: PluginThemeRegistration | undefined): void {
  const hint = takeWallpaperHint(theme)
  if (hint) {
    toast(hint.description, { action: hint.action, duration: 8000 })
  }
}
