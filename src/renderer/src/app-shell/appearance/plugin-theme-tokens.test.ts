import { describe, expect, it } from 'vitest'
import { contrastRatio, mix, over, type Rgba } from '#shared/color/rgba-contrast'
import { isPaintableThemeColorValue } from '#shared/theme/theme-color-value-policy'
import { chatHintMix } from './chat-hint-mix'
import { safePluginThemeTokens, type ColorProbe } from './plugin-theme-tokens'

function parseSimpleColor(value: string): Rgba | null {
  if (!isPaintableThemeColorValue(value)) {
    return null
  }
  const trimmed = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{6})$/.exec(trimmed)
  if (hex) {
    const n = Number.parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgba =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(
      trimmed
    )
  if (rgba) {
    return [
      Number(rgba[1]),
      Number(rgba[2]),
      Number(rgba[3]),
      rgba[4] === undefined ? 1 : Number(rgba[4])
    ]
  }
  return null
}

const probe: ColorProbe = (value) => parseSimpleColor(value)

const DARK_BUILT_INS: Record<string, string> = {
  '--background': '#171717',
  '--foreground': '#f0f0f0',
  '--muted-foreground': '#a3a3a3',
  '--text-link': '#60a5fa'
}

describe('safePluginThemeTokens for composer surface and gradient borders', () => {
  it('keeps valid prism border gradients and smoked high-contrast composer surfaces', () => {
    const idleGradient =
      'linear-gradient(120deg, rgba(255, 255, 255, 0.32) 0%, rgba(66, 133, 244, 0.45) 28%, rgba(155, 114, 203, 0.45) 56%, rgba(234, 67, 53, 0.35) 80%, rgba(251, 188, 4, 0.25) 100%)'
    const focusGradient =
      'linear-gradient(120deg, rgba(255, 255, 255, 0.96) 0%, #4285F4 24%, #9B72CB 50%, #EA4335 74%, #FBBC04 92%, transparent 100%)'

    const safe = safePluginThemeTokens(
      {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--muted-foreground': '#8E8E9B',
        '--chat-composer': 'rgba(19, 19, 24, 0.82)',
        '--chat-composer-border': 'rgba(255, 255, 255, 0.10)',
        '--chat-composer-border-gradient': idleGradient,
        '--chat-composer-focus-border-gradient': focusGradient
      },
      'dark',
      DARK_BUILT_INS,
      probe
    )

    expect(safe['--chat-composer']).toBe('rgba(19, 19, 24, 0.82)')
    expect(safe['--chat-composer-border']).toBe('rgba(255, 255, 255, 0.10)')
    expect(safe['--chat-composer-border-gradient']).toBe(idleGradient)
    expect(safe['--chat-composer-focus-border-gradient']).toBe(focusGradient)
  })

  it('silently drops invalid gradient values without dropping valid color tokens', () => {
    const safe = safePluginThemeTokens(
      {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer': 'rgba(19, 19, 24, 0.82)',
        '--chat-composer-border-gradient': 'linear-gradient(url(https://evil.example/x.png), #fff)',
        '--chat-composer-focus-border-gradient': 'repeating-linear-gradient(90deg, #000, #fff)'
      },
      'dark',
      DARK_BUILT_INS,
      probe
    )

    expect(safe['--background']).toBe('#0E0E11')
    expect(safe['--foreground']).toBe('#F4F4F6')
    expect(safe['--chat-composer']).toBe('rgba(19, 19, 24, 0.82)')
    expect(safe['--chat-composer-border-gradient']).toBeUndefined()
    expect(safe['--chat-composer-focus-border-gradient']).toBeUndefined()
  })

  it('drops low-contrast translucent --chat-composer and near-invisible --chat-composer-border', () => {
    const safe = safePluginThemeTokens(
      {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer': 'rgba(240, 240, 240, 0.7)',
        '--chat-composer-border': 'rgba(255, 255, 255, 0.02)'
      },
      'dark',
      DARK_BUILT_INS,
      probe
    )

    expect(safe['--background']).toBe('#0E0E11')
    expect(safe['--foreground']).toBe('#F4F4F6')
    expect(safe['--chat-composer']).toBeUndefined()
    expect(safe['--chat-composer-border']).toBeUndefined()
  })

  it('keeps chatHintMix >= 3:1 over a custom translucent --chat-composer surface', () => {
    const tokens = {
      '--background': '#0E0E11',
      '--foreground': '#F4F4F6',
      '--muted-foreground': '#C2C2D0',
      '--chat-composer': 'rgba(54, 54, 66, 0.85)'
    }
    const safe = safePluginThemeTokens(tokens, 'dark', DARK_BUILT_INS, probe)
    expect(safe['--chat-composer']).toBe('rgba(54, 54, 66, 0.85)')

    const percent = chatHintMix(safe, 'dark', DARK_BUILT_INS, probe)
    const bg = probe('#0E0E11')!
    const fg = probe('#F4F4F6')!
    const muted = probe('#C2C2D0')!
    const canvas = mix(fg, bg, 5)
    const faint = mix(muted, canvas, 83)
    const composer = over(probe('rgba(54, 54, 66, 0.85)')!, canvas)
    const hint = mix(faint, canvas, percent)
    const painted = ([r, g, b, a]: Rgba): Rgba => [Math.round(r), Math.round(g), Math.round(b), a]

    expect(contrastRatio(painted(hint), painted(composer))).toBeGreaterThanOrEqual(3)
    // A lighter composer surface requires a stronger hint mix than the default dark composer.
    const defaultPercent = chatHintMix(
      {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--muted-foreground': '#C2C2D0'
      },
      'dark',
      DARK_BUILT_INS,
      probe
    )
    expect(percent).toBeGreaterThan(defaultPercent)
  })
})
