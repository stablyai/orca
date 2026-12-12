import { useEffect, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { buildAppFontFamily } from '@/app-shell/appearance/app-font-family'
import { applyCodeFontSmoothing } from '@/lib/editor/appearance/code-font-smoothing'
import { applyMarkdownCodeFontFamily } from '@/lib/editor/appearance/markdown-code-font'
import { useSplitDividerSetting } from '@/hooks/theme/use-split-divider-setting'
import { rebuildAllTerminalWebglRenderers } from '@/lib/pane-manager/pane-manager-registry'
import { applyThemeBackground } from './theme-background'
import { syncThemeBackgroundVideo } from './theme-background-video'
import { usePrefersReducedMotion } from '../../hooks/theme/usePrefersReducedMotion'
import { useWindowActive } from '../../lib/window-activity/use-window-active'
import { tolerantPluginThemeBackgroundRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-background'
import { resolveBackgroundImagePaths } from '../../../../shared/settings/background-image-settings'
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
import { useWorkspaceBackgroundStore } from '../../store/appearance/theme-background'
import { useAppThemePaint } from './use-app-theme-paint'
import {
  usePluginAppThemeSync,
  usePluginTerminalPaletteRefresh
} from '../../store/plugins/appearance/plugin-themes'
import { usePluginIconThemeActivation } from '../../store/plugins/appearance/plugin-icon-themes'
import { usePluginFontRegistration } from '../../store/plugins/appearance/plugin-fonts'
import { scheduleRuntimeGraphSync } from '../../runtime/sync-runtime-graph/graph-sync-scheduler'
import { useAppStore } from '../../store/index'
import { useReduceVisualEffects } from '@/hooks/theme/use-reduce-visual-effects'
import { cacheBackgroundImageUrl, cachedBackgroundImageUrl } from './background-image-cache'
import { syncTitleBarOverlayColors } from '../chrome/sync-title-bar-overlay-colors'

const BACKGROUND_IMAGE_SLOTS = [
  { area: 'left', variable: '--orca-sidebar-background-image', dataset: 'sidebarBackground' },
  {
    area: 'right',
    variable: '--orca-right-sidebar-background-image',
    dataset: 'rightSidebarBackground'
  },
  { area: 'center', variable: '--orca-workspace-background-image', dataset: 'workspaceBackground' }
] as const

const WINDOW_BACKGROUND = {
  variable: '--orca-window-background-image',
  dataset: 'windowBackground'
} as const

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
    useAppStore((s) => (dark ? s.settings?.editorThemeDark : s.settings?.editorThemeLight)),
    pluginThemes
  )
  usePluginTerminalPaletteRefresh()
  usePluginAppThemeSync()
  useSplitDividerSetting()
  const appFontFamily = useAppStore((s) => s.settings?.appFontFamily)
  const codeFontSmoothing = useAppStore((s) => s.settings?.codeFontSmoothing)
  const editorFontFamily = useAppStore((s) => s.settings?.editorFontFamily)
  usePluginIconThemeActivation(useAppStore((s) => s.settings?.pluginIconTheme))
  usePluginFontRegistration()
  const reduceEffects = useReduceVisualEffects(useAppStore((s) => s.settings?.reduceVisualEffects))
  const surfaceOpacity = useAppStore((s) => s.settings?.terminalBackgroundOpacity ?? 1)
  useEffect(() => {
    document.documentElement.style.setProperty(
      '--orca-window-surface-opacity',
      String(surfaceOpacity)
    )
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

  const sidebarTint = useAppStore(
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

  // Why primitive paths: unrelated settings updates replace the settings object, and a new URL would
  // reload the image and flash the translucent surfaces.
  const backgroundSettings = useAppStore(
    useShallow((s) => {
      const paths = resolveBackgroundImagePaths(s.settings)
      return {
        mode: s.settings?.backgroundImageMode === 'separate' ? 'separate' : 'shared',
        left: paths.left,
        right: paths.right,
        center: paths.center,
        revision: s.settings?.backgroundImageRevision
      }
    })
  )
  const workspaceBackgroundActive = useWorkspaceBackgroundStore((s) => s.active)
  // A shared user image owns the window backdrop; a theme video would paint over it.
  const userWindowImageActive = backgroundSettings.mode === 'shared' && workspaceBackgroundActive

  // Why gated: the image only shows through translucent terminals and chats, so otherwise it would
  // cost decode and switch terminals to transparent rendering for nothing.
  const paintsBackground = surfaceOpacity < 1 && !reduceEffects
  useEffect(() => {
    if (pluginThemesLoaded) {
      applyThemeBackground(paintsBackground ? themeBackground : null, surfaceOpacity)
    }
  }, [pluginThemesLoaded, paintsBackground, surfaceOpacity, themeBackground])

  const reduceMotion = usePrefersReducedMotion()
  const video =
    paintsBackground && !reduceMotion && !userWindowImageActive && themeBackground?.videoUrl
      ? themeBackground
      : null
  // Why only while active: each frame costs a decode and a window composite, even unfocused.
  const windowActive = useWindowActive(video !== null)
  useEffect(() => {
    if (pluginThemesLoaded) {
      syncThemeBackgroundVideo(video, windowActive)
    }
  }, [pluginThemesLoaded, video, windowActive])

  useEffect(() => {
    const root = document.documentElement
    const readFile = window.api?.fs?.readFile
    let cancelled = false
    const setImage = (variable: string, dataset: string, url: string | null): boolean => {
      if (!url) {
        root.style.removeProperty(variable)
        delete root.dataset[dataset]
        return false
      }
      root.style.setProperty(variable, `url(${JSON.stringify(url)})`)
      root.dataset[dataset] = ''
      return true
    }
    const readImage = async (path: string): Promise<string | null> => {
      const cached = cachedBackgroundImageUrl(path)
      if (cached) {
        return cached
      }
      if (typeof readFile !== 'function') {
        return null
      }
      const file = await readFile({
        filePath: path,
        access: { kind: 'user-file' },
        rangePreview: true
      }).catch(() => null)
      const url = file?.mediaUrl ?? null
      if (url) {
        cacheBackgroundImageUrl(path, url)
      }
      return url
    }
    const apply = async (): Promise<void> => {
      const { mode, left, right, center } = backgroundSettings
      if (reduceEffects) {
        for (const slot of BACKGROUND_IMAGE_SLOTS) {
          setImage(slot.variable, slot.dataset, null)
        }
        setImage(WINDOW_BACKGROUND.variable, WINDOW_BACKGROUND.dataset, null)
        useWorkspaceBackgroundStore.setState({ active: false })
        syncTitleBarOverlayColors()
        return
      }
      if (mode === 'shared') {
        for (const slot of BACKGROUND_IMAGE_SLOTS) {
          setImage(slot.variable, slot.dataset, null)
        }
        const url = center ? await readImage(center) : null
        if (!cancelled) {
          useWorkspaceBackgroundStore.setState({
            active: setImage(WINDOW_BACKGROUND.variable, WINDOW_BACKGROUND.dataset, url)
          })
          syncTitleBarOverlayColors()
        }
        return
      }
      setImage(WINDOW_BACKGROUND.variable, WINDOW_BACKGROUND.dataset, null)
      const paths = { left, right, center }
      const unique = [
        ...new Set(Object.values(paths).filter((path): path is string => Boolean(path)))
      ]
      const urls = new Map(
        await Promise.all(unique.map(async (path) => [path, await readImage(path)] as const))
      )
      if (cancelled) {
        return
      }
      for (const slot of BACKGROUND_IMAGE_SLOTS) {
        const path = paths[slot.area]
        setImage(slot.variable, slot.dataset, path ? (urls.get(path) ?? null) : null)
      }
      useWorkspaceBackgroundStore.setState({ active: Boolean(center && urls.get(center)) })
      syncTitleBarOverlayColors()
    }
    void apply()
    return () => {
      cancelled = true
    }
  }, [backgroundSettings, reduceEffects])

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
