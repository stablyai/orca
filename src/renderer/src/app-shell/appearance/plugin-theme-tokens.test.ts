import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hexToRgb, type Rgba } from '../../../../shared/color/rgba-contrast'
import { safePluginThemeTokens } from './plugin-theme-tokens'

// Why only white: the test needs one paintable color; every other value stays unresolved.
const whiteOnlyProbe = (value: string): Rgba | null =>
  value === '#ffffff' ? [255, 255, 255, 1] : null

const hexProbe = (value: string): Rgba | null => {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim())
  if (!match) {
    return null
  }
  const [r, g, b] = hexToRgb(`#${match[1]}`)
  return [r, g, b, match[2] ? Number.parseInt(match[2], 16) / 255 : 1]
}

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

  it('drops an editor line or word highlight that hides the text on it', () => {
    const readable = {
      '--background': '#000000',
      '--foreground': '#ffffff',
      '--editor-line-highlight': '#222222',
      '--editor-word-highlight': '#222222'
    }
    expect(safePluginThemeTokens(readable, 'dark', {}, hexProbe)).toEqual(readable)

    const unreadable = {
      '--background': '#000000',
      '--foreground': '#ffffff',
      '--editor-line-highlight': '#ffff00',
      '--editor-word-highlight': '#ffffff'
    }
    expect(safePluginThemeTokens(unreadable, 'dark', {}, hexProbe)).toEqual({
      '--background': '#000000',
      '--foreground': '#ffffff'
    })
  })

  it('drops a word highlight that only hides text on top of the line highlight', () => {
    const base = {
      '--background': '#000000',
      '--editor-surface': '#000000',
      '--foreground': '#ffffff'
    }
    // Readable over the surface alone (10.4:1), unreadable over the line highlight (~3.2:1).
    const failing = {
      ...base,
      '--editor-line-highlight': '#6b6b6b',
      '--editor-word-highlight': '#ffffff40'
    }
    expect(safePluginThemeTokens(failing, 'dark', {}, hexProbe)).toEqual({
      ...base,
      '--editor-line-highlight': '#6b6b6b'
    })

    const passing = {
      ...base,
      '--editor-line-highlight': '#3f3f3f',
      '--editor-word-highlight': '#ffffff40'
    }
    expect(safePluginThemeTokens(passing, 'dark', {}, hexProbe)).toEqual(passing)
  })

  it('checks a word highlight over --accent when the line token is omitted', () => {
    const base = {
      '--background': '#000000',
      '--editor-surface': '#000000',
      '--foreground': '#ffffff',
      '--accent-foreground': '#ffffff'
    }
    const word = { '--editor-word-highlight': '#ffffff40' }
    const unreadableOverAccent = { ...base, ...word, '--accent': '#6b6b6b' }
    expect(safePluginThemeTokens(unreadableOverAccent, 'dark', {}, hexProbe)).toEqual({
      ...base,
      '--accent': '#6b6b6b'
    })

    const readableOverAccent = { ...base, ...word, '--accent': '#1a1a1a' }
    expect(safePluginThemeTokens(readableOverAccent, 'dark', {}, hexProbe)).toEqual(
      readableOverAccent
    )
  })

  it('keeps a readable translucent word highlight when no line highlight is painted', () => {
    const tokens = {
      '--background': '#000000',
      '--editor-surface': '#000000',
      '--foreground': '#ffffff',
      '--editor-word-highlight': '#ffffff40'
    }
    expect(safePluginThemeTokens(tokens, 'dark', {}, hexProbe)).toEqual(tokens)
  })

  it('also checks a word highlight on lines without the current-line highlight', () => {
    const base = {
      '--background': '#303030',
      '--editor-surface': '#303030',
      '--foreground': '#ffffff',
      '--editor-line-highlight': '#000000'
    }
    // Passes over the line highlight (5.7:1) but not over the surface on other lines (3.8:1).
    const unreadableOffLine = { ...base, '--editor-word-highlight': '#ffffff66' }
    expect(safePluginThemeTokens(unreadableOffLine, 'dark', {}, hexProbe)).toEqual(base)

    const readableOnBoth = { ...base, '--editor-word-highlight': '#ffffff40' }
    expect(safePluginThemeTokens(readableOnBoth, 'dark', {}, hexProbe)).toEqual(readableOnBoth)
  })
})
