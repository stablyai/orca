import { useEffect, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { buildAppFontFamily } from '@/app-shell/appearance/app-font-family'
import { applyCodeFontSmoothing } from '@/lib/editor/appearance/code-font-smoothing'
import { applyMarkdownCodeFontFamily } from '@/lib/editor/appearance/markdown-code-font'
import { useSplitDividerSetting } from '@/hooks/theme/use-split-divider-setting'
import { rebuildAllTerminalWebglRenderers } from '@/lib/pane-manager/pane-manager-registry'
import { applyThemeBackground } from './theme-background'
import { applyComposerDecoration } from './theme-composer-decoration'
import { syncRootCssNumber } from './root-css-number'
import { syncThemeBackgroundVideo } from './theme-background-video'
import { usePrefersReducedMotion } from '../../hooks/theme/usePrefersReducedMotion'
import { useWindowActive } from '../../lib/window-activity/use-window-active'
import { tolerantPluginThemeBackgroundRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-background'
import { tolerantComposerDecorationRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-composer-decoration'
import {
  findCodeEditorTheme,
  paintCodeEditorColors,
  resolveCodeEditorTheme
} from '../../lib/editor/appearance/code-editor-theme'
import { browserColorProbe } from './plugin-theme-tokens'
import {
  TINTED_HOST_PILL_OUTLINE_MIX_TOKEN,
  tintedSidebarHostPillOutlineMix
} from './left-sidebar-appearance'
import { useCodeEditorThemeStore } from '../../store/appearance/code-editor-theme'
import { useAppThemePaint } from './use-app-theme-paint'
import {
  usePluginAppThemeSync,
  usePluginTerminalPaletteRefresh
} from '../../store/plugins/appearance/plugin-themes'
import { usePluginIconThemeActivation } from '../../store/plugins/appearance/plugin-icon-themes'
import { usePluginFontRegistration } from '../../store/plugins/appearance/plugin-fonts'
import { scheduleRuntimeGraphSync } from '../../runtime/sync-runtime-graph/graph-sync-scheduler'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useReduceVisualEffects } from '@/hooks/theme/use-reduce-visual-effects'

export function useDocumentAppearance(): void {
  const {
    theme,
    dark,
    requestedDark,
    appTheme,
    pluginTheme,
    pluginThemes,
    pluginThemesLoaded,
    ready,
    appPainted
  } = useAppThemePaint()
  const editorTheme = findCodeEditorTheme(
    useAppStoreKey('settings', (settings) =>
      dark ? settings?.editorThemeDark : settings?.editorThemeLight
    ),
    pluginThemes
  )
  usePluginTerminalPaletteRefresh()
  usePluginAppThemeSync()
  useSplitDividerSetting()
  const appFontFamily = useAppStoreKey('settings', (settings) => settings?.appFontFamily)
  const codeFontSmoothing = useAppStoreKey('settings', (settings) => settings?.codeFontSmoothing)
  const editorFontFamily = useAppStoreKey('settings', (settings) => settings?.editorFontFamily)
  usePluginIconThemeActivation(useAppStoreKey('settings', (settings) => settings?.pluginIconTheme))
  usePluginFontRegistration()
  const reduceEffects = useReduceVisualEffects(
    useAppStoreKey('settings', (settings) => settings?.reduceVisualEffects)
  )
  const surfaceOpacity = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalBackgroundOpacity ?? 1
  )
  useEffect(() => {
    syncRootCssNumber('--orca-window-surface-opacity', surfaceOpacity, 1)
  }, [surfaceOpacity])
  // Why re-parse: the theme list keeps the registration as received, and a newer host may send
  // a background this build cannot paint; it must drop to no image, never reach CSS.
  const registeredBackground = pluginTheme?.background
  const themeBackground = useMemo(
    () =>
      registeredBackground === undefined
        ? undefined
        : tolerantPluginThemeBackgroundRegistration.parse(registeredBackground),
    [registeredBackground]
  )

  useEffect(() => {
    if (theme === 'system') {
      // System theme changes don't mutate the store, so mobile terminal colors need an explicit graph republish.
      scheduleRuntimeGraphSync()
    }
    // Why requestedDark: an OS flip can change the terminal palette without changing `dark`.
  }, [theme, dark, requestedDark])

  const sidebarTint = useAppStoreFields(
    ['settings'],
    useShallow((s) =>
      s.settings?.leftSidebarAppearanceMode === 'tinted'
        ? {
            leftSidebarAppearanceMode: s.settings.leftSidebarAppearanceMode,
            leftSidebarTintColor: s.settings.leftSidebarTintColor,
            leftSidebarTintOpacity: s.settings.leftSidebarTintOpacity
          }
        : null
    )
  )
  // Why after useAppThemePaint: the tinted sidebar is the app's text and background as just painted
  // (ready too, since loading the list can replace the startup cache's colors).
  useEffect(() => {
    if (!theme) {
      return
    }
    const root = document.documentElement
    const computed = getComputedStyle(root)
    const outlineMix = tintedSidebarHostPillOutlineMix(
      sidebarTint,
      {
        foreground: computed.getPropertyValue('--foreground').trim(),
        background: computed.getPropertyValue('--background').trim(),
        base: dark ? 'dark' : 'light'
      },
      browserColorProbe
    )
    if (outlineMix === null) {
      root.style.removeProperty(TINTED_HOST_PILL_OUTLINE_MIX_TOKEN)
    } else {
      root.style.setProperty(TINTED_HOST_PILL_OUTLINE_MIX_TOKEN, `${outlineMix}%`)
    }
  }, [appTheme, ready, theme, dark, sidebarTint])

  // Why gated: the image only shows through translucent terminals and chats, so otherwise it would
  // cost decode and switch terminals to transparent rendering for nothing.
  const paintsBackground = surfaceOpacity < 1 && !reduceEffects
  useEffect(() => {
    if (pluginThemesLoaded) {
      applyThemeBackground(paintsBackground ? themeBackground : null, surfaceOpacity)
    }
  }, [pluginThemesLoaded, paintsBackground, surfaceOpacity, themeBackground])

  const reduceMotion = usePrefersReducedMotion()
  const registeredArt =
    pluginThemesLoaded && !reduceEffects ? pluginTheme?.composerDecoration : undefined
  const art = useMemo(
    () => registeredArt && tolerantComposerDecorationRegistration.parse(registeredArt),
    [registeredArt]
  )
  useEffect(() => applyComposerDecoration(art), [art])

  const video =
    paintsBackground && !reduceMotion && themeBackground?.videoUrl ? themeBackground : null
  // Why only while active: each frame costs a decode and a window composite, even unfocused.
  const windowActive = useWindowActive(video !== null || Boolean(art?.spriteUrl && !reduceMotion))
  useEffect(() => {
    if (!art?.spriteUrl || reduceMotion || !windowActive) {
      return
    }
    const root = document.documentElement
    root.dataset.themeComposerPlaying = ''
    return () => {
      delete root.dataset.themeComposerPlaying
    }
  }, [art?.spriteUrl, reduceMotion, windowActive])
  useEffect(() => {
    if (pluginThemesLoaded) {
      syncThemeBackgroundVideo(video, windowActive)
    }
  }, [pluginThemesLoaded, video, windowActive])

  // Why after useAppThemePaint: a followed editor reads the colors it just painted. Built-in
  // choices resolve before the plugin list loads; a plugin choice follows the app until then.
  useEffect(() => {
    if (!theme) {
      return
    }
    const computed = getComputedStyle(document.documentElement)
    const codeEditorTheme = resolveCodeEditorTheme({
      dark,
      appTheme,
      selected: editorTheme,
      appPainted: appPainted.current,
      readDocument: (token) => computed.getPropertyValue(token),
      probe: browserColorProbe
    })
    paintCodeEditorColors(codeEditorTheme.override)
    useCodeEditorThemeStore.setState(codeEditorTheme)
  }, [appTheme, appPainted, editorTheme, pluginThemesLoaded, theme, dark])

  useEffect(() => {
    document.documentElement.style.setProperty(
      '--app-font-family',
      buildAppFontFamily(appFontFamily)
    )
  }, [appFontFamily])

  useEffect(() => {
    applyMarkdownCodeFontFamily(editorFontFamily)
  }, [editorFontFamily])

  useEffect(() => {
    // WebGL glyph atlases keep the smoothing they were created with; rebuild only on a real change.
    if (applyCodeFontSmoothing(codeFontSmoothing)) {
      rebuildAllTerminalWebglRenderers('code-font-smoothing')
    }
  }, [codeFontSmoothing])
}
