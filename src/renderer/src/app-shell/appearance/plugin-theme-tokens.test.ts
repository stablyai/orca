import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hexToRgb, type Rgba } from '../../../../shared/color/rgba-contrast'
import { parsePluginAppThemeArtifact } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import { nativeChatAppearanceStyle } from '../../components/native-chat/appearance/native-chat-appearance-style'
import { applyPluginAppTheme } from './document-theme'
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

  it('routes a plugin theme --chat-canvas through --chat-canvas-override and preserves fallback', () => {
    const parsed = parsePluginAppThemeArtifact(
      JSON.stringify({
        base: 'dark',
        tokens: {
          '--background': '#1c1b22',
          '--foreground': '#edecee',
          '--chat-canvas': '#15141b'
        }
      }),
      'strict'
    )
    expect(parsed.tokens['--chat-canvas']).toBe('#15141b')

    const props = new Map<string, string>()
    const root = {
      style: {
        setProperty: (key: string, value: string) => {
          props.set(key, value)
        },
        removeProperty: (key: string) => {
          props.delete(key)
          return ''
        }
      }
    }

    const applied = applyPluginAppTheme(
      { id: 'aura-dark', revision: '1', base: 'dark', tokens: parsed.tokens },
      { root, probe: hexProbe, builtIns: () => ({}), storage: null }
    )
    expect(applied['--chat-canvas']).toBe('#15141b')
    expect(props.get('--chat-canvas-override')).toBe('#15141b')
    expect(props.has('--chat-canvas')).toBe(false)

    // Omitting --chat-canvas leaves --chat-canvas-override unset so main.css keeps its color-mix.
    applyPluginAppTheme(
      {
        id: 'aura-dark-no-canvas',
        revision: '2',
        base: 'dark',
        tokens: { '--background': '#1c1b22', '--foreground': '#edecee' }
      },
      { root, probe: hexProbe, builtIns: () => ({}), storage: null }
    )
    expect(props.has('--chat-canvas-override')).toBe(false)
    expect(props.has('--chat-canvas')).toBe(false)

    // Unreadable --chat-canvas is dropped by the contrast check.
    expect(
      safePluginThemeTokens(
        { '--background': '#1c1b22', '--foreground': '#edecee', '--chat-canvas': '#edecee' },
        'dark',
        {},
        hexProbe
      )['--chat-canvas']
    ).toBeUndefined()

    const normalizedMainCss = mainCss.replace(/\r\n/g, '\n')
    const chatCanvasRule = ruleBody(normalizedMainCss, ':root,\n.dark,\n.native-chat-appearance {')
    expect(chatCanvasRule).toContain('--chat-canvas: var(\n    --chat-canvas-override,')
    expect(chatCanvasRule).toContain('color-mix(')

    const matchingStyle = nativeChatAppearanceStyle(
      {
        theme: 'dark',
        terminalThemeDark: 'Aura Dark',
        terminalCustomThemes: [
          { id: 'aura', name: 'Aura Dark', theme: { background: '#0e0d12', foreground: '#ffffff' } }
        ],
        nativeChatAppearance: { matchTerminalInterface: true }
      },
      null,
      true
    )
    expect(matchingStyle['--chat-canvas-override']).toBe('initial')
  })
})
