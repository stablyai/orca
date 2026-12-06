import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hexToRgb, type Rgba } from '../../../../shared/color/rgba-contrast'
import { parsePluginAppThemeArtifact } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import { tintedSidebarHostPillOutline } from './left-sidebar-appearance'
import { hostPillOutlineMix, safePluginThemeTokens } from './plugin-theme-tokens'

// Why only white: the test needs one paintable color; every other value stays unresolved.
const whiteOnlyProbe = (value: string): Rgba | null =>
  value === '#ffffff' ? [255, 255, 255, 1] : null

const hexProbe = (value: string): Rgba | null =>
  /^#[0-9a-f]{6}$/i.test(value.trim()) ? hexToRgb(value.trim()) : null

const mainCss = readFileSync(
  fileURLToPath(new URL('../../assets/main.css', import.meta.url)),
  'utf8'
)

function ruleBody(css: string, selectorSnippet: string): string {
  const index = css.indexOf(selectorSnippet)
  expect(index).toBeGreaterThan(-1)
  const open = css.indexOf('{', index)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

describe('safePluginThemeTokens', () => {
  it('drops the whole required pair when a refused value leaves one side unresolved', () => {
    // Why empty built-ins: like the code editor, nothing would check the foreground that is left.
    const tokens = { '--background': 'CanvasText', '--foreground': '#ffffff' }
    expect(safePluginThemeTokens(tokens, 'dark', {}, whiteOnlyProbe)).toEqual({})
  })

  it('routes a plugin theme --split-divider-hover to thin line, band, and non-thin hover', () => {
    for (const base of ['light', 'dark'] as const) {
      expect(
        safePluginThemeTokens({ '--split-divider-hover': '#2563eb' }, base, {}, hexProbe)
      ).toEqual({ '--split-divider-hover': '#2563eb' })
    }

    const nonThinHover = ruleBody(
      mainCss,
      '.tab-group-split-resize-handle:not(.is-gutter):hover::after'
    )
    const bandHover = ruleBody(mainCss, '.panel-drag-handle:hover > .panel-drag-handle-band,')
    const lineHover = ruleBody(
      mainCss,
      '.panel-drag-handle:hover > .panel-drag-handle-band::before,'
    )

    expect(nonThinHover).toContain('var(--split-divider-hover)')
    expect(nonThinHover).not.toContain('--split-divider-hover-strong')
    expect(bandHover).toContain('var(--split-divider-hover)')
    expect(bandHover).toContain('var(--split-divider-hover-band-mix)')
    expect(lineHover).toContain('var(--split-divider-hover)')
    expect(lineHover).toContain('var(--split-divider-hover-line-mix)')
  })
})

describe('selected host badge outline', () => {
  const colors = {
    '--background': '#2a2a2a',
    '--foreground': '#919191',
    '--worktree-sidebar': '#2a2a2a',
    '--worktree-sidebar-foreground': '#919191',
    '--host-badge': '#222222',
    '--host-badge-foreground': '#eeeeee'
  }

  it.each([
    ['#616161', '#616161'],
    ['#606060', undefined],
    [undefined, undefined]
  ])(
    'paints the optional theme outline %s only when visible on the selected card',
    (border, expected) => {
      const theme = parsePluginAppThemeArtifact(
        JSON.stringify({
          base: 'dark',
          tokens: { ...colors, '--host-badge-border': border }
        }),
        'strict'
      )
      const safe = safePluginThemeTokens(theme.tokens, theme.base, {}, hexProbe)
      expect(safe['--host-badge-border']).toBe(expected)
      expect(safe['--host-badge']).toBe('#222222')
      expect(safe['--host-badge-foreground']).toBe('#eeeeee')
      expect(hostPillOutlineMix(safe, theme.base, {}, hexProbe)).toBe(54)
    }
  )

  it.each([
    ['dark', '#5b5b5b', '#ffffff', '#3e3e3e'],
    ['light', '#a0a0a0', '#000000', '#d1d1d1']
  ] as const)(
    'drops a %s outline that clears only the classic selection wash',
    (base, sidebar, foreground, border) => {
      const theme = {
        '--worktree-sidebar': sidebar,
        '--worktree-sidebar-foreground': foreground,
        '--host-badge-border': border
      }
      expect(
        safePluginThemeTokens(theme, base, {}, hexProbe)['--host-badge-border']
      ).toBeUndefined()
    }
  )

  it('uses the accepted theme wash on both card styles', () => {
    const theme = {
      '--worktree-sidebar': '#5b5b5b',
      '--worktree-sidebar-foreground': '#ffffff',
      '--worktree-sidebar-active': '#6d6d6d',
      '--host-badge-border': '#3e3e3e'
    }
    expect(safePluginThemeTokens(theme, 'dark', {}, hexProbe)).toEqual(theme)
  })

  it('checks both built-in washes over the tint even when the theme specifies a wash', () => {
    const tint = {
      leftSidebarAppearanceMode: 'tinted' as const,
      leftSidebarTintColor: '#acacac',
      leftSidebarTintOpacity: 0.25
    }
    const tokens = {
      '--background': '#404040',
      '--foreground': '#ffffff',
      '--worktree-sidebar-active': '#6d6d6d',
      '--host-badge-border': '#3e3e3e'
    }
    expect(
      tintedSidebarHostPillOutline(tint, { base: 'dark', tokens }, hexProbe)?.border
    ).toBeNull()
  })

  it('checks a translucent outline over the pill fill against a custom selection wash', () => {
    const probe = (value: string): Rgba | null =>
      value === '#ffffff80' ? [255, 255, 255, 0.5] : hexProbe(value)
    const theme = {
      '--worktree-sidebar': '#ffffff',
      '--worktree-sidebar-foreground': '#000000',
      '--worktree-sidebar-active': '#777777',
      '--host-badge': '#000000',
      '--host-badge-foreground': '#ffffff',
      '--host-badge-border': '#ffffff80'
    }
    expect(safePluginThemeTokens(theme, 'light', {}, probe)['--host-badge-border']).toBeUndefined()
    expect(
      safePluginThemeTokens({ ...theme, '--host-badge-border': '#000000' }, 'light', {}, probe)[
        '--host-badge-border'
      ]
    ).toBe('#000000')
  })

  it('rechecks a theme outline against the tinted card and keeps its dim-theme fallback', () => {
    const tint = {
      leftSidebarAppearanceMode: 'tinted' as const,
      leftSidebarTintColor: '#ffffff',
      leftSidebarTintOpacity: 0.35
    }
    const tokens = { '--foreground': '#ffffff', '--background': '#000000' }
    expect(
      tintedSidebarHostPillOutline(
        tint,
        { base: 'dark', tokens: { ...tokens, '--host-badge-border': '#777777' } },
        hexProbe
      )?.border
    ).toBeNull()
    expect(
      tintedSidebarHostPillOutline(
        tint,
        { base: 'dark', tokens: { ...tokens, '--host-badge-border': '#ffffff' } },
        hexProbe
      )?.border
    ).toBe('#ffffff')
    expect(
      tintedSidebarHostPillOutline(
        { ...tint, leftSidebarTintColor: '#18181b', leftSidebarTintOpacity: 0.08 },
        { base: 'dark', tokens: colors },
        hexProbe
      )
    ).toEqual({ mix: 53, border: null })
  })
})
