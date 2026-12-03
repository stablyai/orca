import { pluginAppThemeCssFallback } from '../../../../shared/plugins/artifacts/plugin-theme-css-fallbacks'
import { STATUS_COLORS } from '../../lib/source-control/paths/git-path-decoration'
import { MIN_RING_CONTRAST, MIN_TEXT_CONTRAST } from './plugin-theme-contrast-rules'
import { paintedThemeColors, type ColorProbe } from './plugin-theme-tokens'
import { contrastRatio, mix, over, type Rgba } from '../../../../shared/color/rgba-contrast'

export const TAB_CONTRAST_MIX_TOKEN = '--tab-contrast-mix'
// Keep in sync with --tab-contrast-mix in main.css.
export const TAB_CONTRAST_MIX = { light: 8, dark: 11 } as const
const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]
const UNFOCUSED_ACTIVE_TAB_TOKEN = '--tab-unfocused-active-foreground'

/** The tab the mix paints: light recesses the inactive tabs, dark lifts the active one. */
const MIXED_TAB = { light: '--tab-inactive', dark: '--tab-active' } as const
/** The other tab's fill, which the mixed tab has to stay apart from. */
const OTHER_TAB = { light: '--tab-active', dark: '--tab-inactive' } as const

/** The mix the theme contrast check derives that tab at; a theme's own colors passed there. */
function checkedMix(base: 'light' | 'dark'): number {
  const rule = pluginAppThemeCssFallback(MIXED_TAB[base], base)
  return rule && 'mixForeground' in rule ? rule.mixForeground : TAB_CONTRAST_MIX[base]
}

/** Chrome paints a color-mix or a composite at 8 bits per channel. */
function painted([r, g, b]: Rgba): Rgba {
  return [Math.round(r), Math.round(g), Math.round(b), 1]
}

type TabInk = {
  color: Rgba
  min: number
}

type TabStrip = {
  foreground: Rgba
  bar: Rgba
  /** The other tab's fill (the bar itself unless the theme sets one). */
  otherTab: Rgba
  inks: readonly TabInk[]
}

function inkContrast(ink: Rgba, fill: Rgba): number {
  return contrastRatio(fill, painted(over(ink, fill)))
}

function unfocusedActiveLabel(ink: Rgba, fill: Rgba): string {
  for (let percent = 50; percent >= 0; percent -= 5) {
    const color = painted(mix(fill, ink, percent))
    if (inkContrast(color, fill) >= MIN_TEXT_CONTRAST) {
      return `color-mix(in srgb, var(--tab-active) ${percent}%, var(--tab-active-foreground, var(--foreground)) ${100 - percent}%)`
    }
  }
  return 'var(--tab-active-foreground, var(--foreground))'
}

function mixedFill(foreground: Rgba, bar: Rgba, percent: number): Rgba {
  return painted(mix(foreground, bar, percent))
}

function tabContrastMixOver(strip: TabStrip, base: 'light' | 'dark'): number {
  const { foreground, bar, otherTab, inks } = strip
  const floor = checkedMix(base)
  const oldFill = mixedFill(foreground, bar, floor)
  const otherFill = painted(over(otherTab, bar))
  const separation = contrastRatio(oldFill, otherFill)
  const minimums = inks.map(({ color, min }) => Math.min(min, inkContrast(color, oldFill)))
  for (let percent = TAB_CONTRAST_MIX[base]; percent > floor; percent--) {
    const fill = mixedFill(foreground, bar, percent)
    if (
      contrastRatio(fill, otherFill) >= separation &&
      inks.every(({ color }, index) => inkContrast(color, fill) >= minimums[index])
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
  const bar = effective('--tab-bar')
  const otherTab = effective(OTHER_TAB[base])
  const text = (token: string): TabInk[] => {
    const color = effective(token)
    return color ? [{ color, min: MIN_TEXT_CONTRAST }] : []
  }
  const inactive = text('--tab-inactive-foreground')
  const indicator = effective('--tab-active-indicator')
  const inks =
    base === 'light'
      ? [...inactive, ...text('--tab-active-foreground')]
      : [
          ...text('--tab-active-foreground'),
          ...(indicator ? [{ color: indicator, min: MIN_RING_CONTRAST }] : [])
        ]
  const strip =
    foreground?.[3] === 1 && bar?.[3] === 1 && otherTab ? { foreground, bar, otherTab, inks } : null
  const explicitFill = tokens[MIXED_TAB[base]] ? effective(MIXED_TAB[base]) : null
  const percent = strip && !explicitFill ? tabContrastMixOver(strip, base) : checkedMix(base)
  const fill =
    strip &&
    (explicitFill
      ? painted(over(explicitFill, strip.bar))
      : mixedFill(strip.foreground, strip.bar, percent))
  const overrides: Record<string, string> = { [TAB_CONTRAST_MIX_TOKEN]: `${percent}%` }
  const activeFill = base === 'dark' ? fill : effective('--tab-active')
  if (!tokens[UNFOCUSED_ACTIVE_TAB_TOKEN] && strip && activeFill) {
    overrides[UNFOCUSED_ACTIVE_TAB_TOKEN] = unfocusedActiveLabel(
      effective('--tab-active-foreground') ?? strip.foreground,
      base === 'dark' ? activeFill : painted(over(activeFill, strip.bar))
    )
  }
  for (const [status, source] of Object.entries(STATUS_COLORS)) {
    const ink = effective(`--git-decoration-${status}`)
    const blend =
      strip && fill && ink?.[3] === 1 && percent > checkedMix(base)
        ? decorationMix(ink, fill)
        : undefined
    overrides[`--tab-decoration-${status}`] = blend
      ? `color-mix(in srgb, ${blend}, ${source})`
      : source
  }
  return overrides
}
