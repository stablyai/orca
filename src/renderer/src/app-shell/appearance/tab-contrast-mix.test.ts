import { describe, expect, it } from 'vitest'
import { contrastRatio, hexToRgb, mix, type Rgba } from '../../../../shared/color/rgba-contrast'
import { safePluginThemeTokens, type ColorProbe } from './plugin-theme-tokens'
import { tabContrastTokens } from './tab-contrast-mix'

const probe: ColorProbe = (value) => (/^#[0-9a-f]{3,6}$/i.test(value) ? hexToRgb(value) : null)

// main.css's built-in values for the tokens the tab checks read.
const BUILT_INS = {
  light: {
    '--background': '#ffffff',
    '--foreground': '#0a0a0a',
    '--card': '#ffffff',
    '--muted': '#f5f5f5',
    '--muted-foreground': '#696969',
    '--sidebar': '#fafafa',
    '--worktree-sidebar': '#f5f5f5'
  },
  dark: {
    '--background': '#0a0a0a',
    '--foreground': '#f0f0f0',
    '--card': '#171717',
    '--muted': '#262626',
    '--muted-foreground': '#acacac',
    '--sidebar': '#171717',
    '--worktree-sidebar': '#2a2a2a'
  }
} as const

/** Rounded to 8 bits per channel, as Chrome paints a color-mix or a composite. */
const paintedRgb = (color: Rgba): Rgba => [
  Math.round(color[0]),
  Math.round(color[1]),
  Math.round(color[2]),
  1
]

const mixedActive = (foreground: string, bar: string, percent: number) =>
  paintedRgb(mix(hexToRgb(foreground), hexToRgb(bar), percent))

/** Safe tokens and the mix painted for them, as applyPluginAppTheme computes both. */
function paint(tokens: Record<string, string>, base: 'light' | 'dark') {
  const safe = safePluginThemeTokens(tokens, base, BUILT_INS[base], probe)
  const styles = tabContrastTokens(safe, base, BUILT_INS[base], probe)
  return { safe, styles, mix: Number.parseInt(styles['--tab-contrast-mix'], 10) }
}

describe('tabContrastMix', () => {
  it('paints the full depth for the built-in colors', () => {
    expect(paint({}, 'light').mix).toBe(10)
    expect(paint({}, 'dark').mix).toBe(14)
  })

  it('derives an opaque 82% active label for unfocused split groups when contrast allows', () => {
    for (const base of ['light', 'dark'] as const) {
      const { styles } = paint({}, base)
      expect(styles['--tab-unfocused-active-foreground']).toBe(
        'color-mix(in srgb, var(--pill-active-bg-unfocused-group) 18%, var(--tab-active-foreground, var(--foreground)) 82%)'
      )
    }
  })

  it('preserves a readable fallback label on an explicit dark inactive fill in light mode', () => {
    const tokens = {
      '--background': '#000000',
      '--card': '#141414',
      '--foreground': '#fefefe',
      '--muted': '#000000',
      '--muted-foreground': '#757575',
      '--tab-inactive': '#000000'
    }
    const { safe } = paint(tokens, 'light')
    expect(safe['--tab-inactive']).toBe('#000000')
    expect(safe['--muted-foreground']).toBe('#757575')
    expect(contrastRatio(hexToRgb('#000000'), hexToRgb('#757575'))).toBeGreaterThanOrEqual(4.5)
  })

  it('picks a depth whose painted active pill keeps the active label at 4.5:1', () => {
    const tokens = {
      '--background': '#ffffff',
      '--card': '#ffffff',
      '--foreground': '#232323',
      '--tab-active-foreground': '#6c6c6c'
    }
    // Unrounded, 8% reads 4.50:1; Chrome paints #ededed, which reads 4.49:1.
    const exact = mix(hexToRgb('#232323'), hexToRgb('#ffffff'), 8)
    expect(contrastRatio(exact, hexToRgb('#6c6c6c'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(mixedActive('#232323', '#ffffff', 8), hexToRgb('#6c6c6c'))).toBeLessThan(
      4.5
    )
    const { mix: percent } = paint(tokens, 'light')
    expect(percent).toBeLessThan(8)
    const fill = mixedActive('#232323', '#ffffff', percent)
    expect(contrastRatio(fill, hexToRgb('#6c6c6c'))).toBeGreaterThanOrEqual(4.5)
  })

  it("keeps the tabs apart where a light theme sets only the inactive tab's fill", () => {
    const tokens = { '--tab-bar': '#ffffff', '--tab-inactive': '#ebebeb' }
    const { safe, mix: percent } = paint(tokens, 'light')
    expect(safe).toEqual(tokens)
    const separation = (at: number) =>
      contrastRatio(mixedActive('#0a0a0a', '#ffffff', at), hexToRgb('#ebebeb'))
    expect(separation(10)).toBeLessThan(separation(4))
    expect(separation(percent)).toBeGreaterThanOrEqual(separation(4))
  })

  it("keeps the tabs apart where a dark theme sets only the inactive tab's fill", () => {
    const tokens = { '--tab-bar': '#171717', '--tab-inactive': '#353535' }
    const { safe, mix: percent } = paint(tokens, 'dark')
    expect(safe).toEqual(tokens)
    expect(mixedActive('#f0f0f0', '#171717', 14)).toEqual(hexToRgb('#353535'))
    const separation = (at: number) =>
      contrastRatio(mixedActive('#f0f0f0', '#171717', at), hexToRgb('#353535'))
    expect(separation(percent)).toBeGreaterThanOrEqual(separation(6))
  })

  it('paints the full depth on a tinted light tab bar that sets no tab colors', () => {
    const latte = {
      '--background': '#eff1f5',
      '--foreground': '#4c4f69',
      '--card': '#e6e9ef',
      '--muted-foreground': '#5c5f77'
    }
    const { mix: percent } = paint(latte, 'light')
    expect(percent).toBe(10)
    const active = mixedActive('#4c4f69', '#e6e9ef', percent)
    expect(contrastRatio(active, hexToRgb('#4c4f69'))).toBeGreaterThanOrEqual(4.5)
  })

  it("keeps a light theme's own inactive tab fill that passed before", () => {
    const tokens = {
      '--background': '#ffffff',
      '--foreground': '#666666',
      '--muted-foreground': '#000000',
      '--tab-inactive': '#777777',
      '--tab-active-foreground': '#000000'
    }
    expect(paint(tokens, 'light').safe).toEqual(tokens)
  })

  it('keeps every tab color of a theme that sets them all', () => {
    const light = {
      '--tab-bar': '#dce0e8',
      '--tab-active': '#eff1f5',
      '--tab-active-foreground': '#8637ed',
      '--tab-active-indicator': '#8839ef',
      '--tab-inactive': '#e6e9ef',
      '--tab-inactive-foreground': '#646877'
    }
    const dark = {
      '--tab-bar': '#26282d',
      '--tab-active': '#24385b',
      '--tab-active-foreground': '#d1d3da',
      '--tab-active-indicator': '#759cf0',
      '--tab-inactive': '#26282d',
      '--tab-inactive-foreground': '#a6abb5'
    }
    expect(paint(light, 'light').safe).toEqual(light)
    expect(paint(dark, 'dark').safe).toEqual(dark)
  })
})
