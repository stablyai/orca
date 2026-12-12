import type { TitleBarOverlayColors } from '../../../../shared/app-lifecycle/windows/title-bar-overlay-colors'
import { browserColorProbe, type ColorProbe } from '../../../../shared/color/browser-color-probe'
import { over, rgbaToHex, type Rgba } from '../../../../shared/color/rgba-contrast'
import { getUIZoomFactor } from './ui-zoom'

const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]

const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_COMMA_PATTERN =
  /^rgba?\(\s*([+-]?\d*\.?\d+%?)\s*,\s*([+-]?\d*\.?\d+%?)\s*,\s*([+-]?\d*\.?\d+%?)(?:\s*,\s*([+-]?\d*\.?\d+%?))?\s*\)$/i
const RGB_SPACE_PATTERN =
  /^rgba?\(\s*([+-]?\d*\.?\d+%?)\s+([+-]?\d*\.?\d+%?)\s+([+-]?\d*\.?\d+%?)(?:\s*\/\s*([+-]?\d*\.?\d+%?))?\s*\)$/i

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function parseRgbChannel(token: string): number | null {
  const isPercent = token.endsWith('%')
  const parsed = Number.parseFloat(isPercent ? token.slice(0, -1) : token)
  if (!Number.isFinite(parsed)) {
    return null
  }
  return clamp(isPercent ? (parsed / 100) * 255 : parsed, 0, 255)
}

function parseAlphaChannel(token: string | undefined): number | null {
  if (token === undefined) {
    return 1
  }
  const isPercent = token.endsWith('%')
  const parsed = Number.parseFloat(isPercent ? token.slice(0, -1) : token)
  if (!Number.isFinite(parsed)) {
    return null
  }
  return clamp(isPercent ? parsed / 100 : parsed, 0, 1)
}

/** Parses common CSS color strings (#hex, rgb(), rgba()) directly, falling back to browserColorProbe for hsl/oklch/color-mix/etc. */
export function parseCssColorToRgba(
  raw: string,
  probe: ColorProbe = browserColorProbe
): Rgba | null {
  const value = raw.trim()
  if (!value) {
    return null
  }

  const hexMatch = HEX_PATTERN.exec(value)
  if (hexMatch) {
    const digits = hexMatch[1]
    if (digits.length === 3 || digits.length === 4) {
      const r = Number.parseInt(digits[0] + digits[0], 16)
      const g = Number.parseInt(digits[1] + digits[1], 16)
      const b = Number.parseInt(digits[2] + digits[2], 16)
      const a = digits.length === 4 ? Number.parseInt(digits[3] + digits[3], 16) / 255 : 1
      return [r, g, b, a]
    }
    const r = Number.parseInt(digits.slice(0, 2), 16)
    const g = Number.parseInt(digits.slice(2, 4), 16)
    const b = Number.parseInt(digits.slice(4, 6), 16)
    const a = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1
    return [r, g, b, a]
  }

  const rgbMatch = RGB_COMMA_PATTERN.exec(value) ?? RGB_SPACE_PATTERN.exec(value)
  if (rgbMatch) {
    const r = parseRgbChannel(rgbMatch[1])
    const g = parseRgbChannel(rgbMatch[2])
    const b = parseRgbChannel(rgbMatch[3])
    const a = parseAlphaChannel(rgbMatch[4])
    if (r !== null && g !== null && b !== null && a !== null) {
      return [r, g, b, a]
    }
    return null
  }

  return probe(value)
}

function toOpaque(color: Rgba, backdrop: Rgba): Rgba {
  return color[3] >= 1 ? color : over(color, backdrop)
}

export type CssVariableReader = {
  getPropertyValue: (name: string) => string
}

const SURFACE_TOKENS = [
  '--shell-frame',
  '--worktree-sidebar',
  '--tab-bar',
  '--card',
  '--background'
] as const

const FRAME_SURFACE_TOKENS: ReadonlySet<string> = new Set(['--shell-frame', '--worktree-sidebar'])

const FRAME_SYMBOL_TOKENS = [
  '--worktree-sidebar-foreground',
  '--sidebar-foreground',
  '--foreground'
] as const

const FALLBACK_SYMBOL_TOKENS = ['--foreground'] as const

function resolveFirstColor(
  style: CssVariableReader,
  tokens: readonly string[],
  probe: ColorProbe
): { token: string; rgba: Rgba } | null {
  for (const token of tokens) {
    const raw = style.getPropertyValue(token).trim()
    if (!raw) {
      continue
    }
    const rgba = parseCssColorToRgba(raw, probe)
    if (rgba) {
      return { token, rgba }
    }
  }
  return null
}

/** Resolves the painted frame surface (--shell-frame -> --worktree-sidebar -> --tab-bar -> --card -> --background) and its symbol color into opaque #rrggbb hex. */
export function resolveTitleBarOverlayColorsFromStyle(
  style: CssVariableReader,
  options?: { dark?: boolean; probe?: ColorProbe }
): TitleBarOverlayColors {
  const probe = options?.probe ?? browserColorProbe
  const fallbackBackdrop = options?.dark === false ? WHITE : BLACK

  const rawBackground = style.getPropertyValue('--background').trim()
  const parsedBackground = parseCssColorToRgba(rawBackground, probe)
  const opaqueBackground = parsedBackground
    ? toOpaque(parsedBackground, fallbackBackdrop)
    : fallbackBackdrop

  const parsedSurface = resolveFirstColor(style, SURFACE_TOKENS, probe)
  const opaqueSurface = parsedSurface ? toOpaque(parsedSurface.rgba, opaqueBackground) : null

  const symbolTokens =
    !parsedSurface || FRAME_SURFACE_TOKENS.has(parsedSurface.token)
      ? FRAME_SYMBOL_TOKENS
      : FALLBACK_SYMBOL_TOKENS
  const parsedForeground = resolveFirstColor(style, symbolTokens, probe)
  const opaqueForeground = parsedForeground
    ? toOpaque(parsedForeground.rgba, opaqueSurface ?? opaqueBackground)
    : null

  return {
    ...(opaqueSurface ? { color: rgbaToHex(opaqueSurface) } : {}),
    ...(opaqueForeground ? { symbolColor: rgbaToHex(opaqueForeground) } : {})
  }
}

/** Reads the document's painted theme colors and pushes them to the native Window Controls Overlay. */
export function syncTitleBarOverlayColors(): void {
  if (window.api?.ui?.hasNativeTitleBarOverlay !== true) {
    return
  }
  const root = document.documentElement
  const colors = resolveTitleBarOverlayColorsFromStyle(getComputedStyle(root), {
    dark: root.classList.contains('dark')
  })
  window.api.ui.syncWindowChrome(getUIZoomFactor(), colors)
}
