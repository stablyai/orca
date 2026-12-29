import type { ITheme } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import { HEX_COLOR_RE } from '../../../../../shared/color/color-validation'
import { parseTerminalColor } from '#shared/terminal-themes/terminal-title-contrast'
import type { TerminalViewAttributes } from '../../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { publishTerminalViewAttributes } from './terminal-view-attributes-publisher'
import { contrastRatio, hexToRgb, over, type Rgba } from '../../../../../shared/color/rgba-contrast'

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function isHexColor(value: string): boolean {
  return HEX_COLOR_RE.test(value)
}

const LEGACY_SLIDER_GREY: Rgba = [180, 180, 185, 1]

// Why: muted foregrounds (Solarized Dark, One Dark) rise to the old fixed grey's contrast, capped at opaque.
function sliderAlpha(foreground: Rgba, background: Rgba, alpha: number, greyAlpha: number): number {
  const contrastAt = ([r, g, b]: Rgba, a: number): number =>
    contrastRatio(over([r, g, b, a], background), background)
  const floor = contrastAt(LEGACY_SLIDER_GREY, greyAlpha)
  let next = alpha
  while (next < 1 && contrastAt(foreground, next) < floor) {
    next = Math.round(next * 100 + 1) / 100
  }
  return next
}

function foregroundSliderColors(foreground: string, background: string | undefined): ITheme {
  const fg = hexToRgb(foreground)
  const bg = background && isHexColor(background) ? hexToRgb(background) : null
  const tint = (alpha: number, greyAlpha: number): string =>
    hexToRgba(foreground, bg ? sliderAlpha(fg, bg, alpha, greyAlpha) : alpha)
  return {
    scrollbarSliderBackground: tint(0.35, 0.4),
    scrollbarSliderHoverBackground: tint(0.55, 0.6),
    scrollbarSliderActiveBackground: tint(0.7, 0.8)
  }
}

// Keep pure so settings preview and startup publication can compose the theme without PaneManager.
export function composeActiveTerminalTheme(
  baseTheme: ITheme | null,
  settings: Pick<GlobalSettings, 'terminalBackgroundOpacity' | 'terminalCursorOpacity'>
): ITheme | null {
  if (!baseTheme) {
    return null
  }
  // Why transparent ruler border: scrollbar.width enables xterm's overview ruler, whose border would paint a bright line.
  // Why foreground-tinted thumb: a fixed grey vanished on light themes (#12635); xterm derives non-hex ones. Theme wins.
  const foreground = baseTheme.foreground
  let theme: ITheme = {
    overviewRulerBorder: 'transparent',
    ...(foreground && isHexColor(foreground)
      ? foregroundSliderColors(foreground, baseTheme.background)
      : {}),
    ...baseTheme
  }
  // Why: xterm reads the background alpha from the color when allowTransparency is set.
  const { background } = theme
  const { terminalBackgroundOpacity } = settings
  if (terminalBackgroundOpacity !== undefined && background) {
    if (isHexColor(background)) {
      theme.background = hexToRgba(background, terminalBackgroundOpacity)
    } else {
      const color = parseTerminalColor(background)
      if (color?.every(Number.isFinite)) {
        const [r, g, b] = color
        theme.background = `rgba(${r}, ${g}, ${b}, ${terminalBackgroundOpacity})`
      }
    }
  }
  // Why hex-only: hexToRgba expects a hex input, so named CSS cursor colors are left untouched.
  if (settings.terminalCursorOpacity !== undefined && theme.cursor && isHexColor(theme.cursor)) {
    theme = {
      ...theme,
      cursor: hexToRgba(theme.cursor, settings.terminalCursorOpacity)
    }
  }
  return theme
}

/** Publish at startup so hidden-at-launch PTYs can query OSC 10/11 before any pane mounts; returns whether sent. */
export function publishTerminalViewAttributesAtAppStart(
  configuredSettings: GlobalSettings | null | undefined,
  systemPrefersDark: boolean,
  send?: (attributes: TerminalViewAttributes) => boolean
): boolean {
  if (!configuredSettings) {
    return false
  }
  const appearance = resolveEffectiveTerminalAppearance(configuredSettings, systemPrefersDark)
  const settings = terminalSettingsUnderForcedColors(configuredSettings, appearance)
  const theme = composeActiveTerminalTheme(appearance.theme, settings)
  return send !== undefined
    ? publishTerminalViewAttributes(theme, appearance.mode, settings, send)
    : publishTerminalViewAttributes(theme, appearance.mode, settings)
}
