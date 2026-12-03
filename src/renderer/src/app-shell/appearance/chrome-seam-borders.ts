import { contrastRatio } from '../../../../shared/color/rgba-contrast'
import { paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'

export const STATUS_BAR_TOP_BORDER_TOKEN = '--status-bar-top-border'
export const SIDEBAR_SEAM_BORDER_TOKEN = '--sidebar-seam-border'

// Adjacent borderless chrome surfaces need a visible tonal step; below 1.05 they merge visually.
const MIN_CHROME_SURFACE_SEPARATION = 1.05

/**
 * Keep the footer and sidebar seam borderless when adjacent chrome surfaces separate on their own,
 * and restore a 1px hairline per theme when a plugin or Match Terminal palette makes them match.
 */
export function chromeSeamBorderTokens(
  tokens: Readonly<Record<string, string>>,
  base: 'light' | 'dark',
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe
): Record<string, string> {
  const effective = paintedThemeColors(tokens, base, builtIns, probe)
  const background = effective('--background')
  const editorSurface = effective('--editor-surface')
  const sidebar = effective('--worktree-sidebar')
  const result: Record<string, string> = {}

  if (background?.[3] === 1 && editorSurface?.[3] === 1) {
    result[STATUS_BAR_TOP_BORDER_TOKEN] =
      contrastRatio(background, editorSurface) < MIN_CHROME_SURFACE_SEPARATION
        ? '1px solid var(--border)'
        : 'none'
  }
  if (sidebar?.[3] === 1 && background?.[3] === 1) {
    result[SIDEBAR_SEAM_BORDER_TOKEN] =
      contrastRatio(sidebar, background) < MIN_CHROME_SURFACE_SEPARATION
        ? '1px solid var(--worktree-sidebar-border)'
        : 'none'
  }
  return result
}
