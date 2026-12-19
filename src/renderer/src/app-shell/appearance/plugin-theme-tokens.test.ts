import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hexToRgb, type Rgba } from '../../../../shared/color/rgba-contrast'
import { safePluginThemeTokens } from './plugin-theme-tokens'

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

  it('routes a plugin theme --chat-unread into the chat surface while checking contrast', () => {
    expect(
      safePluginThemeTokens(
        { '--chat-unread': '#b91c1c' },
        'light',
        { '--background': '#ffffff', '--foreground': '#0a0a0a' },
        hexProbe
      )
    ).toEqual({ '--chat-unread': '#b91c1c' })
    expect(
      safePluginThemeTokens(
        { '--chat-unread': '#f87171' },
        'dark',
        { '--background': '#0a0a0a', '--foreground': '#f0f0f0' },
        hexProbe
      )
    ).toEqual({ '--chat-unread': '#f87171' })
    expect(
      safePluginThemeTokens(
        { '--chat-unread': '#ffffff' },
        'light',
        { '--background': '#ffffff', '--foreground': '#0a0a0a' },
        hexProbe
      )
    ).toEqual({})

    const themeVars = ruleBody(mainCss, '@theme inline')
    const chatVars = ruleBody(mainCss, ':root,\n.dark,\n.native-chat-appearance')
    expect(themeVars).toContain('--color-chat-unread: var(--chat-unread-color);')
    expect(chatVars).toContain('--chat-unread-color: var(')
    expect(chatVars).toContain('--chat-unread,')
    expect(chatVars).not.toMatch(/^\s*--chat-unread:/m)
  })
})
