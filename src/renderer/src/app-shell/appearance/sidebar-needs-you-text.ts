import { MIN_TEXT_CONTRAST } from './plugin-theme-contrast-rules'
import type { LeftSidebarStyleVariables } from './left-sidebar-appearance'
import { probeComputedColor } from '../../../../shared/color/browser-color-probe'
import { contrastRatio, over, rgbaToHex, type Rgba } from '../../../../shared/color/rgba-contrast'

const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]
const STATES = ['idle', 'hover', 'active', 'selected'] as const
type RowState = (typeof STATES)[number]
// Why: the browser composites in 8 bits, which can shave a hair off a computed ratio.
const FLOOR = MIN_TEXT_CONTRAST + 0.05

export type NeedsYouSurfaces = {
  accent: Rgba
  page: Rgba
  sidebar: Rgba
  foreground: Rgba
  selectedForeground: Rgba
  /** What each row state paints over the sidebar. */
  washes: Record<Exclude<RowState, 'idle'>, Rgba>
}

/** Per row state, the ink that replaces the Needs you accent where the accent can't be read:
 *  the sidebar's own text color, else black or white, one of which always reads. */
export function needsYouInks(colors: NeedsYouSurfaces): Partial<Record<RowState, string>> {
  const sidebar = over(colors.sidebar, colors.page)
  const inks: Partial<Record<RowState, string>> = {}
  for (const state of STATES) {
    const surface = state === 'idle' ? sidebar : over(colors.washes[state], sidebar)
    const contrast = (ink: Rgba): number => contrastRatio(surface, over(ink, surface))
    if (contrast(colors.accent) >= FLOOR) {
      continue
    }
    const own = state === 'selected' ? colors.selectedForeground : colors.foreground
    const fallback = [own, colors.foreground].find((ink) => contrast(ink) >= FLOOR)
    const extreme = contrast(BLACK) >= contrast(WHITE) ? BLACK : WHITE
    inks[state] = rgbaToHex(fallback ? over(fallback, surface) : extreme)
  }
  return inks
}

/** Measures the sidebar as painted and sets the row states' inks on the root; main.css picks one
 *  by row state. Runs when the sidebar's colors change, never per row. */
export function paintNeedsYouInks(
  sidebarStyle: LeftSidebarStyleVariables | undefined,
  { dark, cardV2 }: { dark: boolean; cardV2: boolean }
): void {
  const element = document.createElement('div')
  for (const [name, value] of Object.entries(sidebarStyle ?? {})) {
    element.style.setProperty(name, String(value))
  }
  document.body.append(element)
  const read = (value: string): Rgba | null => {
    element.style.color = value
    return probeComputedColor(getComputedStyle(element).color)
  }
  const wash = (token: string, percent: number): string =>
    `color-mix(in srgb, var(${token}) ${percent}%, transparent)`
  // Keep in sync with the bot row's idle, hover, active and multi-selected paints in main.css.
  const activePercent = cardV2 ? (dark ? 9 : 7.5) : dark ? 10 : 8
  const accent = read('var(--agent-question-text)')
  const page = read('var(--background)')
  const sidebar = read('var(--worktree-sidebar)')
  const foreground = read('var(--worktree-sidebar-foreground)')
  const selectedForeground = read('var(--worktree-sidebar-accent-foreground)')
  const hover = read(dark ? wash('--sidebar-accent', 40) : wash('--sidebar-foreground', 4))
  const active = read(
    `var(--worktree-sidebar-active, ${wash('--worktree-sidebar-foreground', activePercent)})`
  )
  const selected = read(wash('--worktree-sidebar-accent', 70))
  element.remove()
  const inks =
    accent && page && sidebar && foreground && selectedForeground && hover && active && selected
      ? needsYouInks({
          accent,
          page,
          sidebar,
          foreground,
          selectedForeground,
          washes: { hover, active, selected }
        })
      : {}
  for (const state of STATES) {
    const token = `--bot-needs-you-ink-${state}`
    const ink = inks[state]
    if (ink) {
      document.documentElement.style.setProperty(token, ink)
    } else {
      document.documentElement.style.removeProperty(token)
    }
  }
}
