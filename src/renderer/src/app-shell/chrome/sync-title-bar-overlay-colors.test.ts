import { describe, expect, it } from 'vitest'
import {
  parseCssColorToRgba,
  resolveTitleBarOverlayColorsFromStyle,
  resolveTitleBarOverlaySurface,
  type CssVariableReader,
  type TitleBarOverlayLayoutInput
} from './sync-title-bar-overlay-colors'

function styleFrom(vars: Record<string, string>): CssVariableReader {
  return {
    getPropertyValue: (name: string) => vars[name] ?? ''
  }
}

const BASE_LAYOUT: TitleBarOverlayLayoutInput = {
  leadingOnly: false,
  showSidebar: true,
  sidebarOpen: true,
  showRightSidebarControls: true,
  rightSidebarOpen: true,
  workspaceChromeActive: true,
  creationLayoutActive: false,
  cardBelowHeader: false,
  stackedSidebarOpen: false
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

describe('resolveTitleBarOverlaySurface', () => {
  it('maps layout states to the painted surface behind the native controls', () => {
    expect(resolveTitleBarOverlaySurface(BASE_LAYOUT)).toBe('frame')
    expect(resolveTitleBarOverlaySurface({ ...BASE_LAYOUT, rightSidebarOpen: false })).toBe(
      'tab-strip'
    )
    expect(
      resolveTitleBarOverlaySurface({
        ...BASE_LAYOUT,
        rightSidebarOpen: false,
        cardBelowHeader: true
      })
    ).toBe('frame')
    expect(
      resolveTitleBarOverlaySurface({
        ...BASE_LAYOUT,
        rightSidebarOpen: false,
        workspaceChromeActive: false,
        showSidebar: false
      })
    ).toBe('frame')
    expect(
      resolveTitleBarOverlaySurface({
        ...BASE_LAYOUT,
        rightSidebarOpen: false,
        workspaceChromeActive: false,
        stackedSidebarOpen: true
      })
    ).toBe('content')
    expect(resolveTitleBarOverlaySurface({ ...BASE_LAYOUT, leadingOnly: true })).toBe(
      'left-titlebar'
    )
    expect(
      resolveTitleBarOverlaySurface({ ...BASE_LAYOUT, leadingOnly: true, sidebarOpen: false })
    ).toBe('frame')
  })
})

describe('resolveTitleBarOverlayColorsFromStyle', () => {
  it('uses frame tokens and paired frame foreground when on the shell frame or tinted left titlebar', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--worktree-sidebar': '#2a2a2a',
          '--worktree-sidebar-foreground': '#f0f0f0',
          '--card': '#171717',
          '--background': '#0a0a0a',
          '--foreground': '#ffffff'
        }),
        { dark: true }
      )
    ).toEqual({ color: '#2a2a2a', symbolColor: '#f0f0f0' })

    // Left-aligned tinted titlebar overrides --worktree-sidebar while inheriting root --shell-frame.
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--worktree-sidebar': '#18243a',
          '--worktree-sidebar-foreground': '#e6edf7',
          '--foreground': '#0a0a0a'
        }),
        { dark: false, surface: 'left-titlebar' }
      )
    ).toEqual({ color: '#18243a', symbolColor: '#e6edf7' })

    // Unresolved var() skips to --worktree-sidebar and falls back through --sidebar-foreground.
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': 'var(--worktree-sidebar)',
          '--worktree-sidebar': '#1e1e2e',
          '--sidebar-foreground': '#cdd6f4',
          '--foreground': '#0a0a0a'
        }),
        { dark: false }
      )
    ).toEqual({ color: '#1e1e2e', symbolColor: '#cdd6f4' })
  })

  it('uses tab-strip and content tokens when the right sidebar is closed', () => {
    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--tab-active-base': '#282c34',
          '--background': '#0a0a0a',
          '--foreground': '#f0f0f0'
        }),
        { dark: true, surface: 'tab-strip' }
      )
    ).toEqual({ color: '#282c34', symbolColor: '#f0f0f0' })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#f5f5f5',
          '--tab-active-base': '#ffffff',
          '--background': '#ffffff',
          '--foreground': '#0a0a0a'
        }),
        { dark: false, surface: 'tab-strip' }
      )
    ).toEqual({ color: '#ffffff', symbolColor: '#0a0a0a' })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#2a2a2a',
          '--app-canvas': '#171717',
          '--tab-active-base': '#282c34',
          '--foreground': '#f0f0f0'
        }),
        { dark: true, surface: 'tab-strip', hasBackdrop: true }
      )
    ).toEqual({ color: '#282c34', symbolColor: '#f0f0f0' })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': '#f5f5f5',
          '--background': '#ffffff',
          '--foreground': '#0a0a0a'
        }),
        { dark: false, surface: 'content' }
      )
    ).toEqual({ color: '#ffffff', symbolColor: '#0a0a0a' })
  })

  it('falls back through --tab-bar -> --card -> --background and composites translucent colors', () => {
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
    ).toEqual({ color: '#302040', symbolColor: '#fafafa' })

    expect(
      resolveTitleBarOverlayColorsFromStyle(
        styleFrom({
          '--shell-frame': 'rgba(255, 255, 255, 0.5)',
          '--background': '#000000',
          '--worktree-sidebar-foreground': 'rgba(255, 255, 255, 0.8)'
        }),
        { dark: true }
      )
    ).toEqual({ color: '#808080', symbolColor: '#e6e6e6' })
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
