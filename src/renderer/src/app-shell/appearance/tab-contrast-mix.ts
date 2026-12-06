import { pluginAppThemeCssFallback } from '../../../../shared/plugins/artifacts/plugin-theme-css-fallbacks'
import { STATUS_COLORS } from '../../lib/source-control/paths/git-path-decoration'
import { MIN_TEXT_CONTRAST } from './plugin-theme-contrast-rules'
import { paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'
import { contrastRatio, mix, over, type Rgba } from '../../../../shared/color/rgba-contrast'

export const TAB_CONTRAST_MIX_TOKEN = '--tab-contrast-mix'
// Keep in sync with --tab-contrast-mix in main.css.
export const TAB_CONTRAST_MIX = { light: 12, dark: 18 } as const
// Keep in sync with --pill-active-unfocused-mix and --strip-bg-unfocused-group in main.css.
const UNFOCUSED_ACTIVE_PILL_MIX = { light: 75, dark: 60 } as const
const LIGHT_UNFOCUSED_STRIP_DARKEN = 4
const DARK_UNFOCUSED_STRIP_CARD_MIX = 55
// Keep in sync with --color-pill-active-fg-unfocused-group in main.css (82% foreground = 18% fill).
const UNFOCUSED_ACTIVE_LABEL_FILL_MIX = 18
const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]
const UNFOCUSED_ACTIVE_TAB_TOKEN = '--tab-unfocused-active-foreground'

/** The mix the theme contrast check derives the active pill at; a theme's own colors passed there. */
function checkedMix(base: 'light' | 'dark'): number {
  const rule = pluginAppThemeCssFallback('--tab-active', base)
  return rule && 'mixForeground' in rule ? rule.mixForeground : TAB_CONTRAST_MIX[base]
}

/** Chrome paints a color-mix or a composite at 8 bits per channel. */
function painted([r, g, b]: Rgba): Rgba {
  return [Math.round(r), Math.round(g), Math.round(b), 1]
}

type TabStrip = {
  foreground: Rgba
  bar: Rgba
  /** The page an unfocused dark strip mixes toward. */
  page: Rgba
  /** The inactive tab's fill (the bar itself unless the theme sets one). */
  inactiveTab: Rgba
  inks: readonly Rgba[]
}

function inkContrast(ink: Rgba, fill: Rgba): number {
  return contrastRatio(fill, painted(over(ink, fill)))
}

function unfocusedActiveLabel(ink: Rgba, fill: Rgba): string {
  for (let percent = UNFOCUSED_ACTIVE_LABEL_FILL_MIX; percent > 0; percent -= 3) {
    const color = painted(mix(fill, ink, percent))
    if (inkContrast(color, fill) >= MIN_TEXT_CONTRAST) {
      return `color-mix(in srgb, var(--pill-active-bg-unfocused-group) ${percent}%, var(--tab-active-foreground, var(--foreground)) ${100 - percent}%)`
    }
  }
  return 'var(--tab-active-foreground, var(--foreground))'
}

function mixedFill(foreground: Rgba, bar: Rgba, percent: number): Rgba {
  return painted(mix(foreground, bar, percent))
}

function tabContrastMixOver(strip: TabStrip, base: 'light' | 'dark'): number {
  const { foreground, bar, inactiveTab, inks } = strip
  const floor = checkedMix(base)
  const oldFill = mixedFill(foreground, bar, floor)
  const otherFill = painted(over(inactiveTab, bar))
  const separation = contrastRatio(oldFill, otherFill)
  const minimums = inks.map((color) => Math.min(MIN_TEXT_CONTRAST, inkContrast(color, oldFill)))
  for (let percent = TAB_CONTRAST_MIX[base]; percent > floor; percent--) {
    const fill = mixedFill(foreground, bar, percent)
    if (
      contrastRatio(fill, otherFill) >= separation &&
      inks.every((color, index) => inkContrast(color, fill) >= minimums[index])
    ) {
      return percent
    }
  }
  return floor
}

function decorationMix(ink: Rgba, fill: Rgba): string | undefined {
  if (inkContrast(ink, fill) >= MIN_TEXT_CONTRAST) {
    return undefined
  }
  const toward = inkContrast(BLACK, fill) >= inkContrast(WHITE, fill) ? BLACK : WHITE
  for (let percent = 5; percent <= 100; percent += 5) {
    const color = painted(mix(toward, ink, percent))
    if (inkContrast(color, fill) >= MIN_TEXT_CONTRAST) {
      return `${toward === BLACK ? 'black' : 'white'} ${percent}%`
    }
  }
  return undefined
}

/** Colors derived from the accepted theme tokens, without changing which tokens are accepted. */
export function tabContrastTokens(
  tokens: Readonly<Record<string, string>>,
  base: 'light' | 'dark',
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe
): Record<string, string> {
  const effective = paintedThemeColors(tokens, base, builtIns, probe)
  const foreground = effective('--foreground')
  // Unthemed strips sit on the shell frame (--shell-frame = --worktree-sidebar), which main.css mixes the pill into.
  const bar = tokens['--tab-bar'] ? effective('--tab-bar') : effective('--worktree-sidebar')
  const page = effective('--background')
  // Unthemed inactive tabs are transparent (--color-pill-bg), so they show the strip itself.
  const inactiveTab = tokens['--tab-inactive'] ? effective('--tab-inactive') : bar
  const activeInk = effective('--tab-active-foreground')
  const strip =
    foreground?.[3] === 1 && bar?.[3] === 1 && page?.[3] === 1 && inactiveTab
      ? { foreground, bar, page, inactiveTab, inks: activeInk ? [activeInk] : [] }
      : null
  const explicitActive = tokens['--tab-active'] ? effective('--tab-active') : null
  const percent = strip && !explicitActive ? tabContrastMixOver(strip, base) : checkedMix(base)
  const activeFill =
    strip &&
    (explicitActive
      ? painted(over(explicitActive, strip.bar))
      : mixedFill(strip.foreground, strip.bar, percent))
  const unfocusedStrip = strip
    ? base === 'light'
      ? painted(mix(BLACK, strip.bar, LIGHT_UNFOCUSED_STRIP_DARKEN))
      : painted(mix(strip.bar, strip.page, DARK_UNFOCUSED_STRIP_CARD_MIX))
    : null
  const overrides: Record<string, string> = { [TAB_CONTRAST_MIX_TOKEN]: `${percent}%` }
  if (!tokens[UNFOCUSED_ACTIVE_TAB_TOKEN] && strip && activeFill && unfocusedStrip) {
    const unfocusedActiveFill = painted(
      mix(activeFill, unfocusedStrip, UNFOCUSED_ACTIVE_PILL_MIX[base])
    )
    overrides[UNFOCUSED_ACTIVE_TAB_TOKEN] = unfocusedActiveLabel(
      activeInk ?? strip.foreground,
      unfocusedActiveFill
    )
  }
  for (const [status, source] of Object.entries(STATUS_COLORS)) {
    const ink = effective(`--git-decoration-${status}`)
    const blend =
      strip && activeFill && ink?.[3] === 1 && percent > checkedMix(base)
        ? decorationMix(ink, activeFill)
        : undefined
    overrides[`--tab-decoration-${status}`] = blend
      ? `color-mix(in srgb, ${blend}, ${source})`
      : source
  }
  return overrides
}
