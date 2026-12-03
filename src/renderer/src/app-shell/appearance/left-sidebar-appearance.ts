import type { CSSProperties } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  normalizeLeftSidebarTintColor,
  normalizeLeftSidebarTintOpacity
} from '../../../../shared/sidebar-list/appearance/left-sidebar-appearance'
import { pluginAppThemeCssFallback } from '../../../../shared/plugins/artifacts/plugin-theme-css-fallbacks'
import {
  hostPillOutlineMixOver,
  paintedThemeColors,
  isHostPillBorderVisible,
  v2SelectionWash,
  type ColorProbe
} from './plugin-theme-tokens'
import { mix, type Rgba } from '../../../../shared/color/rgba-contrast'

type LeftSidebarAppearanceSettings = Pick<
  GlobalSettings,
  'leftSidebarAppearanceMode' | 'leftSidebarTintColor' | 'leftSidebarTintOpacity'
>

/** Custom properties for a style prop; React's CSSProperties omits `--*` keys. */
export type LeftSidebarStyleVariables = CSSProperties & Record<`--${string}`, string>

/** Root variable holding the host pill outline mix measured for the tinted sidebar's colors. */
export const TINTED_HOST_PILL_OUTLINE_MIX_TOKEN = '--worktree-tinted-host-pill-outline-mix'

export const TINTED_HOST_PILL_BORDER_TOKEN = '--worktree-tinted-host-pill-border'

function buildTintedSurfaceVariables(background: string): LeftSidebarStyleVariables {
  const foreground = 'var(--foreground)'
  const accent = `color-mix(in srgb, ${foreground} 9%, ${background})`
  // Match global dark --border at 7%; the old 14% sidebar divider was too bright (#5906).
  const border = `color-mix(in srgb, ${foreground} 7%, ${background})`
  const ring = `color-mix(in srgb, ${foreground} 44%, ${background})`
  return {
    '--worktree-sidebar': background,
    '--worktree-sidebar-foreground': foreground,
    '--worktree-sidebar-accent': accent,
    '--worktree-sidebar-accent-foreground': foreground,
    '--worktree-sidebar-border': border,
    '--worktree-sidebar-ring': ring,
    // Mirror shadcn sidebar tokens inside this root for older descendants to follow the chosen appearance.
    '--sidebar': background,
    '--sidebar-foreground': foreground,
    '--sidebar-accent': accent,
    '--sidebar-accent-foreground': foreground,
    '--sidebar-border': border,
    '--sidebar-ring': ring,
    // Why `initial`: the chosen appearance owns this subtree, so a plugin theme's row colors yield
    // to each consumer's built-in fallback derived from the tokens above.
    '--worktree-sidebar-active': 'initial',
    '--worktree-sidebar-active-border': 'initial',
    '--host-badge-border': `var(${TINTED_HOST_PILL_BORDER_TOKEN}, initial)`,
    // Why not the theme's mix: it was measured on the theme's sidebar, not this tint.
    '--worktree-host-pill-outline-mix': `var(${TINTED_HOST_PILL_OUTLINE_MIX_TOKEN}, 40%)`
  }
}

/** Style variables for the tinted left sidebar; undefined in every other mode. */
export function resolveLeftSidebarStyleVariables(
  settings: LeftSidebarAppearanceSettings | null | undefined
): LeftSidebarStyleVariables | undefined {
  if (settings?.leftSidebarAppearanceMode !== 'tinted') {
    return undefined
  }
  const tintColor = normalizeLeftSidebarTintColor(settings.leftSidebarTintColor)
  const tintOpacity = normalizeLeftSidebarTintOpacity(settings.leftSidebarTintOpacity)
  const tintPercent = Number((tintOpacity * 100).toFixed(2))
  return buildTintedSurfaceVariables(
    `color-mix(in srgb, ${tintColor} ${tintPercent}%, var(--background))`
  )
}

/**
 * The host pill outline for the tinted sidebar, measured on the colors it paints: the app's
 * text on the tint mixed into the app background, under the built-in selected wash. Null in every
 * other mode, or when a color can't be resolved.
 */
export function tintedSidebarHostPillOutline(
  settings: LeftSidebarAppearanceSettings | null | undefined,
  app: { tokens: Readonly<Record<string, string>>; base: 'light' | 'dark' },
  probe: ColorProbe
): { mix: number; border: string | null } | null {
  if (settings?.leftSidebarAppearanceMode !== 'tinted') {
    return null
  }
  const effective = paintedThemeColors(app.tokens, app.base, {}, probe)
  const foreground = effective('--foreground')
  const background = effective('--background')
  const tint = probe(normalizeLeftSidebarTintColor(settings.leftSidebarTintColor))
  const washRule = pluginAppThemeCssFallback('--worktree-sidebar-active', app.base)
  if (!foreground || !background || !tint || !washRule || !('tint' in washRule)) {
    return null
  }
  const opacity = normalizeLeftSidebarTintOpacity(settings.leftSidebarTintOpacity)
  const sidebar = mix(tint, background, opacity * 100)
  const wash: Rgba = [foreground[0], foreground[1], foreground[2], washRule.percent / 100]
  const border = effective('--host-badge-border')
  return {
    mix: hostPillOutlineMixOver(foreground, sidebar, wash),
    border:
      border &&
      isHostPillBorderVisible(
        border,
        sidebar,
        effective('--host-badge'),
        wash,
        v2SelectionWash(foreground, app.base)
      )
        ? app.tokens['--host-badge-border']
        : null
  }
}
