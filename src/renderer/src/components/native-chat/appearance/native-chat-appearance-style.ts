import './native-chat-appearance.css'
import { useMemo } from 'react'
import type { CSSProperties } from 'react'
import { useShallow } from '@/store/shallow'
import {
  DEFAULT_NATIVE_CHAT_FONT_SIZE,
  DEFAULT_NATIVE_CHAT_LINE_HEIGHT,
  resolveNativeChatAppearanceSettings,
  resolveNativeChatFontSizes,
  type NativeChatAppearanceSettings
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { DEFAULT_APP_FONT_FAMILY } from '../../../../../shared/app-lifecycle/appearance/app-font-family'
import { resolveConfiguredTerminalColors } from '../../../../../shared/terminal-themes/terminal-theme-selection'
import { MATCH_TERMINAL_APP_THEME } from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import { buildAppFontFamily } from '@/app-shell/appearance/app-font-family'
import { resolveEditorFontStack } from '../../../../../shared/editor/editor-typography'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { isTerminalBackgroundLight } from '../../../../../shared/terminal-themes/terminal-title-contrast'
import { useSystemPrefersDark } from '../../../hooks/theme/use-system-prefers-dark'
import { terminalChatSelectionMix } from '@/app-shell/appearance/chat-selection-mix'
import {
  CHAT_FAINT_MIX,
  CHAT_HINT_MIX_TOKEN,
  TERMINAL_CHAT_MUTED_MIX,
  terminalChatHintMix
} from '@/app-shell/appearance/chat-hint-mix'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

function appendWindowsCodeFallbacksBeforeMonospace(stack: string): string {
  const lower = stack.toLowerCase()
  const extra = [
    !/cascadia mono|cascadia code|consolas/.test(lower) &&
      '"Cascadia Mono", "Cascadia Code", Consolas',
    !/microsoft yahei|meiryo|malgun gothic/.test(lower) &&
      '"Microsoft YaHei", "Meiryo", "Malgun Gothic"'
  ]
    .filter(Boolean)
    .join(', ')
  return !extra
    ? stack
    : /(?:^|,\s*)monospace\s*$/i.test(stack)
      ? stack.replace(
          /(,\s*)?monospace\s*$/i,
          (_, sep?: string) => `${sep ?? ''}${extra}, monospace`
        )
      : `${stack}, ${extra}, monospace`
}

export const NATIVE_CHAT_APPEARANCE_ROOT_CLASS = 'native-chat-appearance bg-chat-canvas'
// One fixed 32px bottom gap under the last row; rail padding covers its 34px macOS overlay.
/** A subagent sheet's header already tops its transcript, so it pads like the sheet's body. */
export function nativeChatTranscriptOuterClass(inSheet = false): string {
  // The end keeps room for the worker chip floating over it (0 without one).
  // A sheet's end fits the loading line (top-1 and one line of text), so showing it adds no height.
  return inSheet
    ? 'overflow-x-clip px-4 pt-4 [--native-chat-end-room:max(--spacing(6),--spacing(1)_+_var(--chat-line-height))] pb-(--native-chat-end-room)'
    : 'native-chat-transcript-inset overflow-x-clip pt-10'
}
export const NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS =
  'mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-[5px]'
/** A group chat's column clips sideways with no gutter around it, so reply actions keep their first
 *  button inside it rather than pulling its glyph onto the reply's edge, where the clip cuts its ring. */
export const BOT_GROUP_TRANSCRIPT_COLUMN_CLASS =
  'space-y-6 overflow-x-clip py-6 [&_[data-native-chat-reply-actions]]:ml-0'

export type NativeChatAppearanceStyle = CSSProperties &
  Record<`--${string}`, string | number> & {
    '--chat-font-size': string
    '--chat-ui-font-size': string
    '--chat-line-height': string
    '--chat-prose-line-height': string
    '--chat-code-font-size': string
    '--chat-content-max-width': string
    '--chat-estimated-line-height': number
    '--chat-estimated-chars-per-line': number
    '--chat-estimated-spacing-scale': number
  }

// Width buckets keep a pixel-by-pixel resize from re-deriving the entire transcript.
export function nativeChatColumnWidthBucket(width: number | null | undefined): number | null {
  return typeof width === 'number' && Number.isFinite(width) && width > 0
    ? Math.max(1, Math.floor(width / 32) * 32)
    : null
}

/** The chat's own default face; a chosen chat or IDE font replaces it. */
const NATIVE_CHAT_SYSTEM_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'

/** Labels, icons and spacing keep their 14px size at the 13px default; elsewhere they stay in 12–20. */
function nativeChatUiFontSize(fontSize: number): number {
  return fontSize === DEFAULT_NATIVE_CHAT_FONT_SIZE ? 14 : Math.max(12, Math.min(20, fontSize))
}

export function usesNativeChatSystemFont(
  settings: Partial<GlobalSettings> | null | undefined
): boolean {
  const appFont = settings?.appFontFamily?.trim() ?? ''
  return !appFont || appFont.toLowerCase() === DEFAULT_APP_FONT_FAMILY.toLowerCase()
}

type NativeChatAppearanceStyleSettings = Partial<GlobalSettings> & {
  readonly windowNativeChatFontSize?: number | null
}

/** Overlay a secondary window's per-window chat font size onto global chat appearance. */
export function withWindowNativeChatFontSize(
  appearance: NativeChatAppearanceSettings | undefined,
  windowFontSize: number | null | undefined
): NativeChatAppearanceSettings | undefined {
  return typeof windowFontSize === 'number' && Number.isFinite(windowFontSize)
    ? { ...appearance, fontSize: windowFontSize }
    : appearance
}

export function selectNativeChatAppearanceSettings(
  settings: NativeChatAppearanceStyleSettings | null | undefined,
  windowNativeChatFontSize?: number | null
) {
  return {
    theme: settings?.theme,
    terminalThemeDark: settings?.terminalThemeDark,
    terminalThemeLight: settings?.terminalThemeLight,
    terminalUseSeparateLightTheme: settings?.terminalUseSeparateLightTheme,
    terminalCustomThemes: settings?.terminalCustomThemes,
    terminalPluginPalettes: settings?.terminalPluginPalettes,
    pluginSystemEnabled: settings?.pluginSystemEnabled,
    disabledPlugins: settings?.disabledPlugins,
    terminalColorOverrides: settings?.terminalColorOverrides,
    terminalColorOverridesLight: settings?.terminalColorOverridesLight,
    pluginAppThemeDark: settings?.pluginAppThemeDark,
    pluginAppThemeLight: settings?.pluginAppThemeLight,
    appFontFamily: settings?.appFontFamily,
    editorFontFamily: settings?.nativeChatAppearance?.matchTerminalInterface
      ? undefined
      : settings?.editorFontFamily,
    terminalFontFamily: settings?.terminalFontFamily,
    terminalFontSize: settings?.nativeChatAppearance?.matchTerminalInterface
      ? settings.terminalFontSize
      : undefined,
    nativeChatAppearance: settings?.nativeChatAppearance,
    windowNativeChatFontSize:
      windowNativeChatFontSize !== undefined
        ? windowNativeChatFontSize
        : (settings?.windowNativeChatFontSize ?? null)
  }
}

/** Body text mix: 88% at 100; 50 and 150 keep their earlier ends. */
function nativeChatContrastMix(contrast: number, light: boolean): number {
  const value = Number.isFinite(contrast) ? Math.min(150, Math.max(50, contrast)) : 100
  const lowest = light ? 64 : 56
  return value < 100 ? 88 - ((100 - value) * (88 - lowest)) / 50 : 88 + ((value - 100) * 12) / 50
}

/** Chat surfaces in the terminal's colors; the app theme already paints them under Match Terminal. */
function applyTerminalChatColors(
  style: NativeChatAppearanceStyle,
  input: {
    background: string
    foreground: string
    light: boolean
    font: string
    appMatchesTerminal: boolean
  }
): void {
  const { background, foreground, light, font, appMatchesTerminal } = input
  const mode = light ? 'light' : 'dark'
  style.colorScheme = mode
  style['--chat-font-family'] = font
  if (!appMatchesTerminal) {
    // Ghost controls inherit a color, so remapping the token alone leaves the app's color in place.
    style.color = 'var(--foreground)'
    const surface = { foreground, background }
    Object.assign(style, {
      '--background': 'var(--chat-canvas)',
      '--foreground': 'var(--chat-foreground-strong)',
      '--muted-foreground': 'var(--chat-source-muted-foreground)',
      '--accent': 'color-mix(in srgb, var(--chat-source-foreground) 9%, var(--chat-canvas))',
      '--muted': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--popover': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--popover-foreground': 'var(--chat-foreground-strong)',
      '--accent-foreground': 'var(--chat-foreground-strong)',
      '--border': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--input': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--card': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--card-foreground': 'var(--chat-foreground-strong)',
      '--primary': 'var(--chat-foreground-strong)',
      '--primary-foreground': 'var(--chat-canvas)',
      '--secondary': 'var(--muted)',
      '--secondary-foreground': 'var(--chat-foreground-strong)',
      '--ring': 'color-mix(in srgb, var(--chat-source-foreground) 44%, var(--chat-canvas))',
      // Why: the terminal palette owns a matching chat, so a plugin theme's chat colors yield too.
      '--chat-user-message': 'initial',
      '--chat-bold-foreground': 'initial',
      '--chat-muted-foreground': 'initial',
      '--chat-inline-code': 'initial',
      '--chat-inline-code-foreground': 'initial',
      '--chat-inline-code-border': 'initial',
      '--chat-code-block': 'initial',
      '--chat-selection': 'initial',
      '--chat-selection-foreground': 'initial',
      '--text-link': 'initial',
      '--chat-source-background': background,
      '--chat-source-foreground': foreground,
      '--chat-source-muted-foreground': `color-mix(in srgb, var(--chat-source-foreground) ${TERMINAL_CHAT_MUTED_MIX}%, var(--chat-canvas))`,
      // Why only here: under the Match Terminal app theme the root already carries a checked mix.
      '--chat-selection-mix': `${terminalChatSelectionMix(surface, mode)}%`,
      [CHAT_HINT_MIX_TOKEN]: `${terminalChatHintMix(surface, mode)}%`
    })
  }
  Object.assign(style, {
    '--chat-canvas-mix': '0%',
    '--chat-faint-mix': `${CHAT_FAINT_MIX[mode]}%`,
    '--chat-user-mix': light ? '6%' : '10%',
    '--chat-user-border-mix': light ? '7%' : '6%',
    '--chat-code-mix': light ? '2%' : '3.5%',
    '--chat-code-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-inline-code-mix': light ? '4%' : '6%',
    '--chat-inline-code-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-inline-code-border-mix': light ? '9%' : '8%',
    '--chat-inline-code-fill-mix': light ? '6%' : '10%',
    // The sentence is in the terminal font too, so code needs no size correction.
    '--chat-inline-code-size': '1em',
    '--chat-composer-mix': light ? '0%' : '8%',
    '--chat-composer-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-composer-border-mix': light ? '14%' : '15%',
    '--question-card-border-mix': light ? '14%' : '16%',
    '--question-option-border-mix': light ? '16%' : '12%'
  })
}

export function nativeChatAppearanceStyle(
  settings: NativeChatAppearanceStyleSettings | null | undefined,
  measuredColumnWidthPx?: number | null,
  systemPrefersDark = getSystemPrefersDark()
): NativeChatAppearanceStyle {
  const effectiveNativeChatAppearance = withWindowNativeChatFontSize(
    settings?.nativeChatAppearance,
    settings?.windowNativeChatFontSize
  )
  const appearance = resolveNativeChatAppearanceSettings(effectiveNativeChatAppearance)
  const { width } = appearance
  const { fontSize, codeFontSize, lineHeightPx, matching } = resolveNativeChatFontSizes(
    settings ? { ...settings, nativeChatAppearance: effectiveNativeChatAppearance } : settings
  )
  // Message text can scale up to 28px; labels, controls and spacing stay in the chat's 12–20 range.
  const uiFontSize = matching
    ? Math.max(12, Math.min(20, fontSize))
    : nativeChatUiFontSize(fontSize)
  // Reserve the 9-unit rail plus a 12px scrollbar per side, tapering below the rail breakpoint.
  const contentMaxWidth = {
    comfortable: '46rem',
    wide: '60rem',
    adaptive:
      'max(50cqi + 136px, min(100cqi - max(96px, 18 * var(--spacing) + 24px), 80cqi + 64px))',
    full: '100%'
  }[width]
  const maxWidthPx =
    width === 'wide' ? 960 : width === 'comfortable' ? 736 : Number.POSITIVE_INFINITY
  const measuredWidth = nativeChatColumnWidthBucket(measuredColumnWidthPx)
  const columnWidthPx = Math.min(measuredWidth ?? (width === 'wide' ? 960 : 736), maxWidthPx)
  const proseLineHeightPx =
    appearance.lineHeight === DEFAULT_NATIVE_CHAT_LINE_HEIGHT
      ? lineHeightPx
      : Math.round(fontSize * appearance.lineHeight)
  const font = buildFontFamily(settings?.terminalFontFamily ?? '')
  // Keep Windows CJK glyphs in chat code/command output off SimSun (Song serif) without changing xterm's canvas stack (#58476).
  const codeFont = appendWindowsCodeFallbacksBeforeMonospace(
    matching ? font : resolveEditorFontStack(settings)
  )
  const style: NativeChatAppearanceStyle = {
    '--chat-font-size': `${fontSize}px`,
    '--chat-ui-font-size': `${uiFontSize}px`,
    '--chat-line-height': `${lineHeightPx}px`,
    '--chat-prose-line-height': `${proseLineHeightPx}px`,
    '--chat-code-font-size': `${codeFontSize}px`,
    '--chat-content-max-width': contentMaxWidth,
    '--chat-estimated-line-height':
      ((22 * fontSize) / DEFAULT_NATIVE_CHAT_FONT_SIZE) * (proseLineHeightPx / lineHeightPx),
    '--chat-estimated-chars-per-line': Math.max(
      1,
      Math.floor((((96 * columnWidthPx) / 736) * 14) / fontSize)
    ),
    '--chat-estimated-spacing-scale': uiFontSize / 14,
    '--chat-code-font-family': codeFont,
    ...(appearance.fontFamily
      ? { '--chat-font-family': buildAppFontFamily(appearance.fontFamily) }
      : usesNativeChatSystemFont(settings)
        ? { '--chat-font-family': NATIVE_CHAT_SYSTEM_FONT_FAMILY }
        : {})
  }
  let light = settings?.theme === 'light' || (settings?.theme === 'system' && !systemPrefersDark)
  const appMatchesTerminal =
    (light ? settings?.pluginAppThemeLight : settings?.pluginAppThemeDark) ===
    MATCH_TERMINAL_APP_THEME
  if (matching || appMatchesTerminal) {
    const colors = resolveConfiguredTerminalColors(
      {
        theme: settings?.theme ?? 'dark',
        terminalThemeDark: settings?.terminalThemeDark ?? '',
        terminalThemeLight: settings?.terminalThemeLight ?? '',
        terminalUseSeparateLightTheme: settings?.terminalUseSeparateLightTheme ?? false,
        terminalCustomThemes: settings?.terminalCustomThemes,
        terminalPluginPalettes: settings?.terminalPluginPalettes,
        pluginSystemEnabled: settings?.pluginSystemEnabled,
        disabledPlugins: settings?.disabledPlugins,
        terminalColorOverrides: settings?.terminalColorOverrides,
        terminalColorOverridesLight: settings?.terminalColorOverridesLight
      },
      systemPrefersDark
    )
    const readable = Boolean(colors.background && colors.foreground)
    const background = readable ? colors.background! : '#000000'
    const foreground = readable ? colors.foreground! : '#fafafa'
    // Why also for the app theme: Match Terminal can paint the mode the setting doesn't ask for;
    // an unreadable palette keeps the requested mode, as the app does.
    light = readable || matching ? isTerminalBackgroundLight(background) : light
    if (matching) {
      applyTerminalChatColors(style, { background, foreground, light, font, appMatchesTerminal })
    }
  }
  const bodyMix = matching ? 100 : nativeChatContrastMix(appearance.contrast, light)
  style['--chat-foreground-mix'] = `${bodyMix}%`
  // Hover, in-progress text, user bubbles and bold assistant text share this contrast boost.
  style['--chat-strong-mix'] = `${Math.min(100, bodyMix + 10)}%`
  return style
}

export function useNativeChatAppearanceStyle(
  settings: NativeChatAppearanceStyleSettings | null | undefined,
  measuredColumnWidthPx?: number | null
): NativeChatAppearanceStyle {
  const selectInputs = useShallow(selectNativeChatAppearanceSettings)
  const inputs = selectInputs(settings)
  const systemPrefersDark = useSystemPrefersDark()
  const measuredWidth = nativeChatColumnWidthBucket(measuredColumnWidthPx)
  return useMemo(
    () => nativeChatAppearanceStyle(inputs, measuredWidth, systemPrefersDark),
    [inputs, measuredWidth, systemPrefersDark]
  )
}
