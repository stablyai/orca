import type { TitleBarOverlayColors } from '#shared/app-lifecycle/windows/title-bar-overlay-colors'
import { browserColorProbe, type ColorProbe } from '#shared/color/browser-color-probe'
import { hexToRgb, over, rgbaToHex, type Rgba } from '#shared/color/rgba-contrast'
import { dialogOverlayStylesInPaintOrder, observeDialogOverlays } from './observe-dialog-overlays'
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

export type TitleBarOverlaySurface =
  | 'frame'
  | 'left-titlebar'
  | 'right-sidebar'
  | 'content'
  | 'tab-strip'

export type TitleBarOverlayLayoutInput = {
  /** Native buttons sit on the leading (left) edge only (Linux with left-aligned buttons). */
  leadingOnly: boolean
  showSidebar: boolean
  sidebarOpen: boolean
  showRightSidebarControls: boolean
  rightSidebarOpen: boolean
  workspaceChromeActive: boolean
  creationLayoutActive: boolean
  /** Docked rail + collapsed left sidebar: top 36px sits on the shell frame above the workspace card. */
  cardBelowHeader: boolean
  /** Non-workspace page with docked left sidebar open: .titlebar sits inside [data-workspace-shell-content]. */
  stackedSidebarOpen: boolean
}

export type TitleBarOverlayTarget = {
  surface: TitleBarOverlaySurface
  topRightGroupId?: string | null
}

/** Identifies which painted chrome surface sits behind the native Window Controls Overlay. */
export function resolveTitleBarOverlaySurface(
  layout: TitleBarOverlayLayoutInput
): TitleBarOverlaySurface {
  if (layout.leadingOnly) {
    return layout.showSidebar && layout.sidebarOpen ? 'left-titlebar' : 'frame'
  }
  if (layout.showRightSidebarControls && layout.rightSidebarOpen) {
    return 'right-sidebar'
  }
  if (!layout.workspaceChromeActive) {
    return layout.stackedSidebarOpen || (layout.creationLayoutActive && !layout.cardBelowHeader)
      ? 'content'
      : 'frame'
  }
  return layout.cardBelowHeader ? 'frame' : 'tab-strip'
}

const FRAME_SURFACE_TOKENS = [
  '--shell-frame',
  '--worktree-sidebar',
  '--tab-bar',
  '--card',
  '--background'
] as const

const LEFT_TITLEBAR_SURFACE_TOKENS = [
  '--worktree-sidebar',
  '--shell-frame',
  '--tab-bar',
  '--card',
  '--background'
] as const

const TAB_STRIP_SURFACE_TOKENS = [
  '--tab-active-base',
  '--tab-bar',
  '--card',
  '--background'
] as const
const CONTENT_SURFACE_TOKENS = ['--background', '--card'] as const

const FRAME_OWNED_SURFACE_TOKENS: ReadonlySet<string> = new Set([
  '--shell-frame',
  '--worktree-sidebar'
])

const FRAME_SYMBOL_TOKENS = [
  '--shell-frame-foreground',
  '--worktree-sidebar-foreground',
  '--sidebar-foreground',
  '--foreground'
] as const

const TAB_BAR_SYMBOL_TOKENS = ['--tab-active-foreground', '--foreground'] as const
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

function surfaceTokensFor(
  surface: TitleBarOverlaySurface,
  hasBackdrop: boolean
): readonly string[] {
  if (surface === 'left-titlebar') {
    return LEFT_TITLEBAR_SURFACE_TOKENS
  }
  if (surface === 'tab-strip') {
    return TAB_STRIP_SURFACE_TOKENS
  }
  if (surface === 'content') {
    return hasBackdrop ? FRAME_SURFACE_TOKENS : CONTENT_SURFACE_TOKENS
  }
  return FRAME_SURFACE_TOKENS
}

/** Resolves the surface painted behind the native controls and its matching symbol color into opaque #rrggbb hex. */
export function resolveTitleBarOverlayColorsFromStyle(
  style: CssVariableReader,
  options?: {
    dark?: boolean
    probe?: ColorProbe
    surface?: TitleBarOverlaySurface
    hasBackdrop?: boolean
  }
): TitleBarOverlayColors {
  const probe = options?.probe ?? browserColorProbe
  const fallbackBackdrop = options?.dark === false ? WHITE : BLACK
  const surface = options?.surface ?? 'frame'
  const hasBackdrop = options?.hasBackdrop === true

  const rawBackground = style.getPropertyValue('--background').trim()
  const parsedBackground = parseCssColorToRgba(rawBackground, probe)
  const opaqueBackground = parsedBackground
    ? toOpaque(parsedBackground, fallbackBackdrop)
    : fallbackBackdrop

  const parsedSurface = resolveFirstColor(style, surfaceTokensFor(surface, hasBackdrop), probe)
  const opaqueSurface = parsedSurface ? toOpaque(parsedSurface.rgba, opaqueBackground) : null

  let symbolTokens: readonly string[] = FALLBACK_SYMBOL_TOKENS
  if (surface === 'tab-strip') {
    symbolTokens = style.getPropertyValue('--tab-bar').trim()
      ? TAB_BAR_SYMBOL_TOKENS
      : FALLBACK_SYMBOL_TOKENS
  } else if (
    surface !== 'content' &&
    (!parsedSurface || FRAME_OWNED_SURFACE_TOKENS.has(parsedSurface.token))
  ) {
    symbolTokens = FRAME_SYMBOL_TOKENS
  } else if (surface === 'content' && hasBackdrop) {
    symbolTokens = FRAME_SYMBOL_TOKENS
  }

  const parsedForeground = resolveFirstColor(style, symbolTokens, probe)
  const opaqueForeground = parsedForeground
    ? toOpaque(parsedForeground.rgba, opaqueSurface ?? opaqueBackground)
    : null

  return {
    ...(opaqueSurface ? { color: rgbaToHex(opaqueSurface) } : {}),
    ...(opaqueForeground ? { symbolColor: rgbaToHex(opaqueForeground) } : {})
  }
}

let activeOverlayTarget: TitleBarOverlayTarget = { surface: 'frame', topRightGroupId: null }
let lastSyncedOverlayKey: string | null = null

function findTopRightStripElement(groupId: string | null | undefined): Element | null {
  if (!groupId) {
    return null
  }
  let fallback: Element | null = null
  for (const strip of document.querySelectorAll('[data-tab-group-strip-id]')) {
    if (strip.getAttribute('data-tab-group-strip-id') !== groupId) {
      continue
    }
    if (strip.hasAttribute('data-shell-top-strip')) {
      return strip
    }
    fallback ??= strip
  }
  return fallback
}

function resolveStyleElement(root: HTMLElement, target: TitleBarOverlayTarget): Element {
  // A tinted frame is scoped to .app-layout; the right sidebar's header keeps the root's frame color.
  if (target.surface === 'frame') {
    return document.querySelector('.app-layout') ?? root
  }
  if (target.surface === 'left-titlebar') {
    return document.querySelector('.titlebar-left') ?? root
  }
  if (target.surface === 'tab-strip') {
    return (
      document.querySelector('[data-tab-group-title-bar]') ??
      findTopRightStripElement(target.topRightGroupId) ??
      root
    )
  }
  return root
}

export function observeTitleBarDialogs(): (() => void) | undefined {
  if (window.api?.ui?.hasNativeTitleBarOverlay !== true) {
    return
  }
  return observeDialogOverlays(syncTitleBarOverlayColors)
}

/** Reads the painted color of the active surface behind the native Window Controls Overlay and syncs main. */
export function syncTitleBarOverlayColors(target?: TitleBarOverlayTarget): void {
  if (target) {
    activeOverlayTarget = target
  }
  if (window.api?.ui?.hasNativeTitleBarOverlay !== true) {
    return
  }
  const root = document.documentElement
  const styleElement = resolveStyleElement(root, activeOverlayTarget)
  const hasBackdrop =
    root.hasAttribute('data-window-material') || root.hasAttribute('data-theme-background')
  const colors = resolveTitleBarOverlayColorsFromStyle(getComputedStyle(styleElement), {
    dark: root.classList.contains('dark'),
    surface: activeOverlayTarget.surface,
    hasBackdrop
  })
  // Native controls paint above the DOM. Composite the same scrims over their theme colors.
  for (const style of dialogOverlayStylesInPaintOrder()) {
    const background = parseCssColorToRgba(style.backgroundColor)
    if (!background || background[3] === 0) {
      continue
    }
    const [r, g, b, alpha] = background
    const scrim: Rgba = [r, g, b, alpha * Number(style.opacity)]
    if (colors.color) {
      colors.color = rgbaToHex(over(scrim, hexToRgb(colors.color)))
    }
    if (colors.symbolColor) {
      colors.symbolColor = rgbaToHex(over(scrim, hexToRgb(colors.symbolColor)))
    }
  }
  const key = `${colors.color ?? ''}|${colors.symbolColor ?? ''}`
  if (key === lastSyncedOverlayKey) {
    return
  }
  lastSyncedOverlayKey = key
  window.api.ui.syncWindowChrome(getUIZoomFactor(), colors)
}
