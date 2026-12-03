import { pluginAppThemeCssFallback } from '../../../../shared/plugins/artifacts/plugin-theme-css-fallbacks'
import { UNFOCUSED_SPLIT_GROUP_OPACITY } from '../../components/tab-group/panel/split-group-dim'
import { STATUS_COLORS } from '../../lib/source-control/paths/git-path-decoration'
import { MIN_TEXT_CONTRAST } from './plugin-theme-contrast-rules'
import { paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'
import { contrastRatio, mix, over, type Rgba } from '../../../../shared/color/rgba-contrast'

export const TAB_CONTRAST_MIX_TOKEN = '--tab-contrast-mix'
// Keep in sync with --tab-contrast-mix in main.css.
export const TAB_CONTRAST_MIX = { light: 8, dark: 14 } as const
// Keep in sync with --pill-active-unfocused-mix and --strip-bg-unfocused-group in main.css.
const UNFOCUSED_ACTIVE_PILL_MIX = { light: 65, dark: 40 } as const
const LIGHT_UNFOCUSED_STRIP_DARKEN = 4
const DARK_UNFOCUSED_STRIP_CARD_MIX = 55
// Keep in sync with --color-pill-active-fg-unfocused-group in main.css (82% foreground = 18% fill).
const UNFOCUSED_ACTIVE_LABEL_FILL_MIX = 18
// Keep in sync with --tab-inactive-label in main.css: how much black a light unfocused split
// group mixes into the fallback inactive tab label, against the group's dimming.
const UNFOCUSED_TAB_LABEL_DARKEN = 10
const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]
const UNFOCUSED_TAB_LABEL_TOKEN = '--tab-unfocused-inactive-label'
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

/** How a color shows in an unfocused split group, which paints at reduced opacity over the page. */
function dimmed(color: Rgba, page: Rgba): Rgba {
  return painted(mix(color, page, UNFOCUSED_SPLIT_GROUP_OPACITY * 100))
}

type TabStrip = {
  foreground: Rgba
  bar: Rgba
  /** What an unfocused split group shows through. */
  page: Rgba
  /** The inactive tab's fill (the bar itself unless the theme sets one). */
  inactiveTab: Rgba
  inks: readonly Rgba[]
}

function inkContrast(ink: Rgba, fill: Rgba, page?: Rgba): number {
  const label = painted(over(ink, fill))
  return page ? contrastRatio(dimmed(fill, page), dimmed(label, page)) : contrastRatio(fill, label)
}

function unfocusedLabel(ink: Rgba, fill: Rgba, page: Rgba): Rgba {
  const contrast = inkContrast(ink, fill, page)
  if (ink[3] < 1 || contrast >= MIN_TEXT_CONTRAST) {
    return ink
  }
  const darker = painted(mix(BLACK, ink, UNFOCUSED_TAB_LABEL_DARKEN))
  return inkContrast(darker, fill, page) > contrast &&
    inkContrast(darker, fill) >= inkContrast(ink, fill)
    ? darker
    : ink
}

function unfocusedActiveLabel(ink: Rgba, fill: Rgba, page: Rgba): string {
  for (let percent = UNFOCUSED_ACTIVE_LABEL_FILL_MIX; percent > 0; percent -= 3) {
    const color = painted(mix(fill, ink, percent))
    if (
      inkContrast(color, fill) >= MIN_TEXT_CONTRAST &&
      inkContrast(color, fill, page) >= MIN_TEXT_CONTRAST
    ) {
      return `color-mix(in srgb, var(--pill-active-bg-unfocused-group) ${percent}%, var(--tab-active-foreground, var(--foreground)) ${100 - percent}%)`
    }
  }
  return 'var(--tab-active-foreground, var(--foreground))'
}

function mixedFill(foreground: Rgba, bar: Rgba, percent: number): Rgba {
  return painted(mix(foreground, bar, percent))
}

function tabContrastMixOver(strip: TabStrip, base: 'light' | 'dark'): number {
  const { foreground, bar, page, inactiveTab, inks } = strip
  const floor = checkedMix(base)
  const oldFill = mixedFill(foreground, bar, floor)
  const otherFill = painted(over(inactiveTab, bar))
  const dimmedOtherFill = dimmed(otherFill, page)
  const separation = contrastRatio(oldFill, otherFill)
  const dimmedSeparation = contrastRatio(dimmed(oldFill, page), dimmedOtherFill)
  const minimums = inks.map((color) => ({
    focused: Math.min(MIN_TEXT_CONTRAST, inkContrast(color, oldFill)),
    unfocused: Math.min(MIN_TEXT_CONTRAST, inkContrast(color, oldFill, page))
  }))
  for (let percent = TAB_CONTRAST_MIX[base]; percent > floor; percent--) {
    const fill = mixedFill(foreground, bar, percent)
    if (
      contrastRatio(fill, otherFill) >= separation &&
      contrastRatio(dimmed(fill, page), dimmedOtherFill) >= dimmedSeparation &&
      inks.every((color, index) => {
        const minimum = minimums[index]
        return (
          inkContrast(color, fill) >= minimum.focused &&
          inkContrast(color, fill, page) >= minimum.unfocused
        )
      })
    ) {
      return percent
    }
  }
  return floor
}

function decorationMix(ink: Rgba, fill: Rgba, page: Rgba): string | undefined {
  if (
    inkContrast(ink, fill) >= MIN_TEXT_CONTRAST &&
    inkContrast(ink, fill, page) >= MIN_TEXT_CONTRAST
  ) {
    return undefined
  }
  const toward = inkContrast(BLACK, fill, page) >= inkContrast(WHITE, fill, page) ? BLACK : WHITE
  for (let percent = 5; percent <= 100; percent += 5) {
    const color = painted(mix(toward, ink, percent))
    if (
      inkContrast(color, fill) >= MIN_TEXT_CONTRAST &&
      inkContrast(color, fill, page) >= MIN_TEXT_CONTRAST
    ) {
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
  const bar = effective('--tab-bar')
  const page = effective('--background')
  const inactiveTab = effective('--tab-inactive')
  const activeInk = effective('--tab-active-foreground')
  const inactiveFallback =
    base === 'light' && !tokens['--tab-inactive-foreground']
      ? effective('--tab-inactive-foreground')
      : null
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
  const unfocusedInactiveFill =
    unfocusedStrip &&
    (tokens['--tab-inactive'] && inactiveTab
      ? painted(over(inactiveTab, unfocusedStrip))
      : unfocusedStrip)
  const darken =
    base === 'light' &&
    strip &&
    unfocusedInactiveFill &&
    inactiveFallback &&
    unfocusedLabel(inactiveFallback, unfocusedInactiveFill, strip.page) !== inactiveFallback
  const overrides: Record<string, string> = {
    [TAB_CONTRAST_MIX_TOKEN]: `${percent}%`,
    [UNFOCUSED_TAB_LABEL_TOKEN]: darken
      ? `color-mix(in srgb, black ${UNFOCUSED_TAB_LABEL_DARKEN}%, var(--muted-foreground))`
      : 'var(--muted-foreground)'
  }
  if (!tokens[UNFOCUSED_ACTIVE_TAB_TOKEN] && strip && activeFill && unfocusedStrip) {
    const unfocusedActiveFill = painted(
      mix(activeFill, unfocusedStrip, UNFOCUSED_ACTIVE_PILL_MIX[base])
    )
    overrides[UNFOCUSED_ACTIVE_TAB_TOKEN] = unfocusedActiveLabel(
      activeInk ?? strip.foreground,
      unfocusedActiveFill,
      strip.page
    )
  }
  for (const [status, source] of Object.entries(STATUS_COLORS)) {
    const ink = effective(`--git-decoration-${status}`)
    const blend =
      strip && activeFill && ink?.[3] === 1 && percent > checkedMix(base)
        ? decorationMix(ink, activeFill, strip.page)
        : undefined
    overrides[`--tab-decoration-${status}`] = blend
      ? `color-mix(in srgb, ${blend}, ${source})`
      : source
  }
  return overrides
}
