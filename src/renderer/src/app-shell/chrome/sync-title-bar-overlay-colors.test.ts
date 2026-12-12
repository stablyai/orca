import { describe, expect, it } from 'vitest'
import {
  parseCssColorToRgba,
  resolveTitleBarOverlayColorsFromStyle,
  type CssVariableReader
} from './sync-title-bar-overlay-colors'

function styleFrom(vars: Record<string, string>): CssVariableReader {
  return {
    getPropertyValue: (name: string) => vars[name] ?? ''
  }
}

describe('parseCssColorToRgba', () => {
  it('parses hex, rgb(), and rgba() formats', () => {
    expect(parseCssColorToRgba('#171717')).toEqual([23, 23, 23, 1])
    expect(parseCssColorToRgba('#fff')).toEqual([255, 255, 255, 1])
    expect(parseCssColorToRgba('#30204080')).toEqual([48, 32, 64, 128 / 255])
    expect(parseCssColorToRgba('rgb(48, 32, 64)')).toEqual([48, 32, 64, 1])
    expect(parseCssColorToRgba('rgba(48, 32, 64, 0.5)')).toEqual([48, 32, 64, 0.5])
    expect(parseCssColorToRgba('rgb(48 32 64 / 50%)')).toEqual([48, 32, 64, 0.5])
  })

  it('delegates non-hex/non-rgb colors to the browser probe', () => {
    const stubProbe = (value: string) =>
      value === 'oklch(0.3 0.08 300)' ? ([48, 32, 64, 1] as const) : null
    expect(parseCssColorToRgba('oklch(0.3 0.08 300)', stubProbe)).toEqual([48, 32, 64, 1])
    expect(parseCssColorToRgba('invalid', stubProbe)).toBeNull()
  })
})

describe('resolveTitleBarOverlayColorsFromStyle', () => {
  it('prefers --tab-bar, falling back to --card then --background', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--tab-bar': 'rgb(48, 32, 64)',
          '--card': '#171717',
          '--background': '#0a0a0a',
          '--foreground': '#fafafa'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#302040',
      symbolColor: '#fafafa'
    })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--card': '#fff',
          '--background': '#f5f5f5',
          '--foreground': '#0a0a0a'
        }),
        { dark: false }
      )
    ).toEqual({
      color: '#ffffff',
      symbolColor: '#0a0a0a'
    })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--background': '#1e1e2e',
          '--foreground': '#cdd6f4'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#1e1e2e',
      symbolColor: '#cdd6f4'
    })
  })

  it('composites translucent --tab-bar over --background into opaque hex', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--tab-bar': 'rgba(255, 255, 255, 0.5)',
          '--background': '#000000',
          '--foreground': 'rgba(255, 255, 255, 0.8)'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#808080',
      symbolColor: '#e6e6e6'
    })
  })

  it('makes the native overlay transparent while a background image is active', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--tab-bar': '#f5f5f5',
          '--foreground': '#0a0a0a'
        }),
        { dark: false, backgroundImageActive: true }
      )
    ).toEqual({
      color: '#00000000',
      symbolColor: '#0a0a0a'
    })
  })
})
