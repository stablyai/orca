import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  PLUGIN_APP_THEME_TOKENS,
  type PluginThemeRegistration
} from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import { MATCH_TERMINAL_APP_THEME } from '../../../../shared/plugins/appearance/plugin-theme-settings'
import {
  browserColorProbe,
  HOST_PILL_OUTLINE_MIX_TOKEN,
  hostPillOutlineMix,
  safePluginThemeTokens,
  type ColorProbe
} from './plugin-theme-tokens'
import { CHAT_SELECTION_MIX_TOKEN, chatSelectionMix } from './chat-selection-mix'
import { chromeSeamBorderTokens } from './chrome-seam-borders'
import {
  CHAT_CANVAS_MIX,
  CHAT_HINT_MIX_TOKEN,
  chatHintMix,
  terminalChatFocusRingMix
} from './chat-hint-mix'
import { noticeSurfaceTokens } from './notice-surface-tokens'
import { tabContrastTokens } from './tab-contrast-mix'
import { themeAccentButtonTokens } from './theme-accent-button-tokens'
import { isPaintableThemeColorValue } from '../../../../shared/theme/theme-color-value-policy'

export type DocumentThemePreference = GlobalSettings['theme']

export const THEME_TRANSITION_DISABLED_CLASS = 'theme-transition-disabled'

const DARK_MODE_QUERY = '(prefers-color-scheme: dark)'

type ThemeClassList = {
  add: (...tokens: string[]) => void
  remove: (...tokens: string[]) => void
  toggle: (token: string, force?: boolean) => boolean
}

type ThemeRoot = {
  classList: ThemeClassList
}

type ThemeMediaMatcher = (query: string) => Pick<MediaQueryList, 'matches'>
type ThemeAnimationFrame = (callback: FrameRequestCallback) => number
type ThemeCancelAnimationFrame = (handle: number) => void

type ApplyDocumentThemeOptions = {
  root?: ThemeRoot
  matchMedia?: ThemeMediaMatcher
  requestAnimationFrame?: ThemeAnimationFrame
  cancelAnimationFrame?: ThemeCancelAnimationFrame
  disableTransitions?: boolean
}

let pendingTransitionDisableFrames: number[] = []

function cancelPendingTransitionDisableFrames(cancelFrame: ThemeCancelAnimationFrame): void {
  for (const frameId of pendingTransitionDisableFrames) {
    cancelFrame(frameId)
  }
  pendingTransitionDisableFrames = []
}

function systemPrefersDark(
  matchMedia: ThemeMediaMatcher = window.matchMedia.bind(window)
): boolean {
  return matchMedia(DARK_MODE_QUERY).matches
}

export function resolveDocumentTheme(
  theme: DocumentThemePreference,
  matchMedia?: ThemeMediaMatcher
): boolean {
  if (theme === 'dark') {
    return true
  }
  if (theme === 'light') {
    return false
  }
  return systemPrefersDark(matchMedia)
}

export function applyDocumentTheme(
  theme: DocumentThemePreference,
  options: ApplyDocumentThemeOptions = {}
): void {
  const root = options.root ?? document.documentElement
  const disableTransitions = options.disableTransitions ?? true
  const shouldUseDarkTheme = resolveDocumentTheme(theme, options.matchMedia)

  if (disableTransitions) {
    root.classList.add(THEME_TRANSITION_DISABLED_CLASS)
  }

  root.classList.toggle('dark', shouldUseDarkTheme)
  // Mirror light for symmetric observation; Tailwind still styles only dark.
  root.classList.toggle('light', !shouldUseDarkTheme)

  if (!disableTransitions) {
    return
  }

  const requestFrame = options.requestAnimationFrame ?? window.requestAnimationFrame.bind(window)
  const cancelFrame = options.cancelAnimationFrame ?? window.cancelAnimationFrame.bind(window)
  cancelPendingTransitionDisableFrames(cancelFrame)

  // Wait two frames for root theme recalculation before restoring transitions to avoid staggered fades.
  const firstFrame = requestFrame(() => {
    pendingTransitionDisableFrames = pendingTransitionDisableFrames.filter(
      (id) => id !== firstFrame
    )
    const secondFrame = requestFrame(() => {
      pendingTransitionDisableFrames = pendingTransitionDisableFrames.filter(
        (id) => id !== secondFrame
      )
      root.classList.remove(THEME_TRANSITION_DISABLED_CLASS)
    })
    pendingTransitionDisableFrames.push(secondFrame)
  })
  pendingTransitionDisableFrames.push(firstFrame)
}

type PluginThemeRoot = {
  style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>
  toggleAttribute?: (name: string, force?: boolean) => boolean
}

export type CachedPluginAppTheme = {
  id: string
  revision: string
  base: 'light' | 'dark'
  tokens: Record<string, string>
}

/** What an app theme paint needs: a plugin theme, or one Orca synthesizes (Match Terminal). */
export type AppThemePaint = Pick<PluginThemeRegistration, 'base' | 'tokens'> & {
  id: string
  revision: string
}

type PluginThemePaintOptions = {
  root?: PluginThemeRoot
  probe?: ColorProbe
  /** Built-in token values for the current light/dark mode; read from the document by default. */
  builtIns?: () => Record<string, string>
}

const PUBLIC_TOKENS = new Set<string>(PLUGIN_APP_THEME_TOKENS)
const appliedPluginTokens = new WeakMap<object, readonly string[]>()
// Why: plugin themes load after discovery and Match Terminal after settings; repainting from
// this cache before first paint avoids flashing the built-in theme on every launch.
const PLUGIN_THEME_CACHE_KEY = 'orca.pluginAppTheme.lastApplied'

function setPluginTokens(root: PluginThemeRoot, tokens: Record<string, string>): void {
  for (const token of appliedPluginTokens.get(root) ?? []) {
    if (!tokens[token]) {
      root.style.removeProperty(token)
    }
  }
  for (const [token, value] of Object.entries(tokens)) {
    root.style.setProperty(token, value)
  }
  appliedPluginTokens.set(root, Object.keys(tokens))
  // Why: main.css keeps pane-matched tab strips off plugin themes, whose tab contrast is checked over --tab-bar/--card.
  root.toggleAttribute?.('data-plugin-app-theme', Object.keys(tokens).length > 0)
}

function documentBuiltIns(): Record<string, string> {
  const style = getComputedStyle(document.documentElement)
  const read = (token: string): string => style.getPropertyValue(token).trim()
  return {
    ...Object.fromEntries(PLUGIN_APP_THEME_TOKENS.map((token) => [token, read(token)])),
    // Why: chat paints an omitted link color as --callout-note, so the bubble check needs it.
    '--text-link': read('--text-link') || read('--callout-note')
  }
}

// Why: menus, dialogs and panel popovers paint a fixed tint, which would ignore the theme's --popover
// (a true-black theme got grey dialogs, and panel text lost contrast on the fixed fill).
const FLOATING_SURFACE_TOKENS = [
  '--floating-surface',
  '--dialog-surface',
  '--panel-surface'
] as const

function withFloatingSurfaces(tokens: Record<string, string>): Record<string, string> {
  const popover = tokens['--popover']
  return popover
    ? { ...tokens, ...Object.fromEntries(FLOATING_SURFACE_TOKENS.map((token) => [token, popover])) }
    : tokens
}

const MAX_WARNED_TOKENS = 8
let lastUnpaintableWarning = ''

/** One dev warning per theme that sets colors Orca won't paint; names only, values are the
 *  plugin's own text. */
function warnUnpaintableTokens(themeId: string, tokens: Readonly<Record<string, string>>): void {
  const names = Object.keys(tokens).filter((token) => !isPaintableThemeColorValue(tokens[token]))
  const key = `${themeId}:${names.join(',')}`
  if (key === lastUnpaintableWarning) {
    return
  }
  // Why also for a clean theme: switching back to a flagged one must warn again.
  lastUnpaintableWarning = key
  if (names.length === 0) {
    return
  }
  const shown = names.slice(0, MAX_WARNED_TOKENS).join(', ')
  const more = names.length > MAX_WARNED_TOKENS ? ` +${names.length - MAX_WARNED_TOKENS}` : ''
  console.warn(
    `[plugin-theme] ${names.length} token(s) keep Orca's colors because their values change with the color scheme or are not plain colors: ${shown}${more}`
  )
}

/** Paints tokens that stay readable over this mode's built-ins; returns what was painted. */
function paintPluginTokens(
  { id, tokens, base }: Pick<CachedPluginAppTheme, 'id' | 'tokens' | 'base'>,
  options: PluginThemePaintOptions
): Record<string, string> {
  const root = options.root ?? document.documentElement
  // Why clear first: built-ins must be read without the previous theme's overrides.
  setPluginTokens(root, {})
  const builtIns = (options.builtIns ?? documentBuiltIns)()
  const probe = options.probe ?? browserColorProbe
  const safe = safePluginThemeTokens(tokens, base, builtIns, probe)
  if (import.meta.env.DEV) {
    warnUnpaintableTokens(id, tokens)
  }
  const foreground = safe['--foreground'] ?? builtIns['--foreground']
  const background = safe['--background'] ?? builtIns['--background']
  const chatRings: Record<string, string> =
    id === MATCH_TERMINAL_APP_THEME && foreground && background
      ? {
          '--chat-focus-ring-mix': `${terminalChatFocusRingMix({ foreground, background }, base, probe, CHAT_CANVAS_MIX[base])}%`,
          '--chat-focus-ring-flat-mix': `${terminalChatFocusRingMix({ foreground, background }, base, probe)}%`
        }
      : {}
  setPluginTokens(root, {
    // Why: plugin themes keep the strip canvas on --card, the surface the tab contrast check judges.
    '--app-canvas': 'var(--tab-bar, var(--card))',
    // Why: the theme contrast check judges tab text over --card, so the pill keeps mixing into it, not the frame.
    '--tab-active-base': 'var(--tab-bar, var(--card))',
    ...withFloatingSurfaces(safe),
    [HOST_PILL_OUTLINE_MIX_TOKEN]: `${hostPillOutlineMix(safe, base, builtIns, probe)}%`,
    [CHAT_SELECTION_MIX_TOKEN]: `${chatSelectionMix(safe, base, builtIns, probe)}%`,
    [CHAT_HINT_MIX_TOKEN]: `${chatHintMix(safe, base, builtIns, probe)}%`,
    ...chatRings,
    ...tabContrastTokens(safe, base, builtIns, probe),
    ...noticeSurfaceTokens(safe, base, builtIns, probe),
    ...themeAccentButtonTokens(safe, builtIns, probe),
    ...chromeSeamBorderTokens(safe, base, builtIns, probe)
  })
  return safe
}

function writeCache(storage: Storage | null, cached: CachedPluginAppTheme | null): void {
  try {
    if (cached) {
      storage?.setItem(PLUGIN_THEME_CACHE_KEY, JSON.stringify(cached))
    } else {
      storage?.removeItem(PLUGIN_THEME_CACHE_KEY)
    }
  } catch {
    // Storage can be full or unavailable; the cache only shortens startup flashes.
  }
}

/** Overlays an app theme's safe tokens and returns them; tokens it no longer sets fall back to
 *  main.css. Call after the document's light/dark mode matches the theme's base. */
export function applyPluginAppTheme(
  theme: AppThemePaint | null,
  options: PluginThemePaintOptions & { storage?: Storage | null } = {}
): Record<string, string> {
  const storage = options.storage === undefined ? globalThis.localStorage : options.storage
  if (!theme) {
    lastUnpaintableWarning = ''
    setPluginTokens(options.root ?? document.documentElement, {})
    writeCache(storage, null)
    return {}
  }
  const tokens = paintPluginTokens(theme, options)
  writeCache(storage, { id: theme.id, revision: theme.revision, base: theme.base, tokens })
  return tokens
}

/** The last applied plugin theme, for painting before settings and plugins load. */
export function readCachedPluginAppTheme(
  storage: Storage | null = globalThis.localStorage ?? null
): CachedPluginAppTheme | null {
  try {
    const cached: unknown = JSON.parse(storage?.getItem(PLUGIN_THEME_CACHE_KEY) ?? 'null')
    if (
      typeof cached !== 'object' ||
      cached === null ||
      !('id' in cached) ||
      typeof cached.id !== 'string' ||
      !('revision' in cached) ||
      typeof cached.revision !== 'string' ||
      !('base' in cached) ||
      (cached.base !== 'light' && cached.base !== 'dark') ||
      !('tokens' in cached) ||
      typeof cached.tokens !== 'object' ||
      cached.tokens === null
    ) {
      return null
    }
    const tokens = Object.fromEntries(
      Object.entries(cached.tokens).filter(
        (entry): entry is [string, string] =>
          PUBLIC_TOKENS.has(entry[0]) && typeof entry[1] === 'string'
      )
    )
    return { id: cached.id, revision: cached.revision, base: cached.base, tokens }
  } catch {
    return null
  }
}

/** Repaints a cached theme at startup, re-checked against this mode's built-ins. */
export function applyCachedPluginAppTheme(
  cached: CachedPluginAppTheme,
  options: PluginThemePaintOptions = {}
): void {
  paintPluginTokens(cached, options)
}
