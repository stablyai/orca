import { describe, expect, it } from 'vitest'
import { hexToRgb, mix } from '../../../../shared/color/rgba-contrast'
import { completePluginAppThemeTokens } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import { applyPluginAppTheme } from '../appearance/document-theme'
import type { ColorProbe } from '../appearance/plugin-theme-tokens'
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

const probe: ColorProbe = (value) => {
  const hexMatch = /^#[0-9a-f]{3,6}$/i.exec(value.trim())
  if (hexMatch) {
    return hexToRgb(hexMatch[0])
  }
  const mixMatch =
    /^color-mix\(in srgb,\s*(#[0-9a-f]{3,6})\s+(\d+(?:\.\d+)?)%,\s*(#[0-9a-f]{3,6})\)$/i.exec(
      value.trim()
    )
  if (mixMatch) {
    return mix(hexToRgb(mixMatch[1]), hexToRgb(mixMatch[3]), Number(mixMatch[2]))
  }
  return null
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
  it('prefers --shell-frame and --worktree-sidebar over --tab-bar/--card/--background in dark and light modes', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--worktree-sidebar': '#2a2a2a',
          '--worktree-sidebar-foreground': '#f0f0f0',
          '--tab-bar': '#111111',
          '--card': '#171717',
          '--background': '#0a0a0a',
          '--foreground': '#ffffff'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#2a2a2a',
      symbolColor: '#f0f0f0'
    })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#f5f5f5',
          '--worktree-sidebar': '#f5f5f5',
          '--worktree-sidebar-foreground': '#0a0a0a',
          '--card': '#ffffff',
          '--background': '#ffffff',
          '--foreground': '#171717'
        }),
        { dark: false }
      )
    ).toEqual({
      color: '#f5f5f5',
      symbolColor: '#0a0a0a'
    })

    // A contrasting dark frame in a light theme keeps readable frame symbols instead of dark --foreground.
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': 'var(--worktree-sidebar)',
          '--worktree-sidebar': '#1e1e2e',
          '--worktree-sidebar-foreground': '#cdd6f4',
          '--card': '#ffffff',
          '--background': '#ffffff',
          '--foreground': '#0a0a0a'
        }),
        { dark: false }
      )
    ).toEqual({
      color: '#1e1e2e',
      symbolColor: '#cdd6f4'
    })
  })

  it('falls back through symbol tokens (--worktree-sidebar-foreground -> --sidebar-foreground -> --foreground) and surface tokens (--tab-bar -> --card -> --background)', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--sidebar-foreground': '#e4e4e7',
          '--foreground': '#ffffff'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#2a2a2a',
      symbolColor: '#e4e4e7'
    })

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

  it('composites translucent frame surfaces over --background into opaque hex', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': 'rgba(255, 255, 255, 0.5)',
          '--background': '#000000',
          '--worktree-sidebar-foreground': 'rgba(255, 255, 255, 0.8)'
        }),
        { dark: true }
      )
    ).toEqual({
      color: '#808080',
      symbolColor: '#e6e6e6'
    })
  })

  it('tracks live theme switches across built-in dark, custom plugin themes, and built-in light', () => {
    const builtInsByMode: Record<'dark' | 'light', Record<string, string>> = {
      dark: {
        '--background': '#0a0a0a',
        '--foreground': '#f0f0f0',
        '--card': '#171717',
        '--sidebar': '#171717',
        '--sidebar-foreground': '#f0f0f0',
        '--worktree-sidebar': '#2a2a2a',
        '--worktree-sidebar-foreground': '#f0f0f0'
      },
      light: {
        '--background': '#ffffff',
        '--foreground': '#0a0a0a',
        '--card': '#ffffff',
        '--sidebar': '#fafafa',
        '--sidebar-foreground': '#0a0a0a',
        '--worktree-sidebar': '#f5f5f5',
        '--worktree-sidebar-foreground': '#0a0a0a'
      }
    }

    let mode: 'dark' | 'light' = 'dark'
    const inlineTokens = new Map<string, string>()
    const root = {
      style: {
        setProperty: (token: string, value: string | null) => {
          inlineTokens.set(token, value ?? '')
        },
        removeProperty: (token: string) => {
          inlineTokens.delete(token)
          return ''
        }
      }
    }
    // Mirrors main.css where :root defines --shell-frame: var(--worktree-sidebar).
    const computedStyle: CssVariableReader = {
      getPropertyValue: (name: string) => {
        const key = name === '--shell-frame' ? '--worktree-sidebar' : name
        return inlineTokens.get(key) ?? builtInsByMode[mode][key] ?? ''
      }
    }

    // Built-in dark
    expect(resolveTitleBarOverlayColorsFromStyle(computedStyle, { dark: true, probe })).toEqual({
      color: '#2a2a2a',
      symbolColor: '#f0f0f0'
    })

    // Switch to a custom dark plugin theme with explicit sidebar frame colors
    applyPluginAppTheme(
      {
        id: 'midnight-violet',
        revision: '1',
        base: 'dark',
        tokens: completePluginAppThemeTokens({
          '--background': '#13111c',
          '--foreground': '#e9e4f8',
          '--card': '#191625',
          '--worktree-sidebar': '#231f33',
          '--worktree-sidebar-foreground': '#d8d0f2'
        })
      },
      { root, probe, builtIns: () => ({ ...builtInsByMode.dark }), storage: null }
    )
    expect(resolveTitleBarOverlayColorsFromStyle(computedStyle, { dark: true, probe })).toEqual({
      color: '#231f33',
      symbolColor: '#d8d0f2'
    })

    // Switch to a minimal custom theme whose frame is derived via color-mix()
    applyPluginAppTheme(
      {
        id: 'minimal-slate',
        revision: '1',
        base: 'dark',
        tokens: completePluginAppThemeTokens({
          '--background': '#10141c',
          '--foreground': '#e6edf7'
        })
      },
      { root, probe, builtIns: () => ({ ...builtInsByMode.dark }), storage: null }
    )
    expect(resolveTitleBarOverlayColorsFromStyle(computedStyle, { dark: true, probe })).toEqual({
      color: '#21252e',
      symbolColor: '#e6edf7'
    })

    // Switch back to built-in light
    mode = 'light'
    applyPluginAppTheme(null, { root, storage: null })
    expect(resolveTitleBarOverlayColorsFromStyle(computedStyle, { dark: false, probe })).toEqual({
      color: '#f5f5f5',
      symbolColor: '#0a0a0a'
    })
  })
})
