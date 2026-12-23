import { describe, expect, it } from 'vitest'
import type { ColorProbe } from '../../../app-shell/appearance/plugin-theme-tokens'
import { derivePluginMonacoTheme } from './plugin-monaco-theme'

const probe: ColorProbe = (value) => {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim())
  if (!match) {
    return null
  }
  const channel = (offset: number): number =>
    Number.parseInt(match[1].slice(offset, offset + 2), 16)
  return [channel(0), channel(2), channel(4), match[2] ? Number.parseInt(match[2], 16) / 255 : 1]
}

const BASE: Record<string, string> = {
  '--background': '#1e1e1e',
  '--editor-surface': '#1e1e1e',
  '--foreground': '#f0f0f0',
  '--accent': '#404040',
  '--ring': '#808080'
}

function monacoColors(tokens: Record<string, string>) {
  const theme = derivePluginMonacoTheme({
    base: 'dark',
    read: (token) => tokens[token] ?? '',
    painted: tokens,
    probe
  })
  if (!theme) {
    throw new Error('expected a Monaco theme')
  }
  return theme.data.colors
}

describe('derivePluginMonacoTheme editor UI colors', () => {
  it('uses a theme-chosen line highlight instead of the accent', () => {
    const colors = monacoColors({ ...BASE, '--editor-line-highlight': '#264f78' })
    expect(colors['editor.lineHighlightBackground']).toBe('#264f78')
  })

  it('keeps the accent line highlight and Monaco defaults when the tokens are omitted', () => {
    const colors = monacoColors(BASE)
    expect(colors['editor.lineHighlightBackground']).toBe('#404040')
    expect(
      Object.keys(colors).filter(
        (key) => key.startsWith('editorIndentGuide.') || key === 'editor.wordHighlightBackground'
      )
    ).toEqual([])
  })

  it('paints indent guides, active guides and word highlight at all six levels', () => {
    const colors = monacoColors({
      ...BASE,
      '--editor-indent-guide': '#3a3a3a',
      '--editor-indent-guide-active': '#6a6a6a',
      '--editor-word-highlight': '#2a4a6a66'
    })
    for (let level = 1; level <= 6; level += 1) {
      expect(colors[`editorIndentGuide.background${level}`]).toBe('#3a3a3a')
      expect(colors[`editorIndentGuide.activeBackground${level}`]).toBe('#6a6a6a')
    }
    expect(colors['editor.wordHighlightBackground']).toBe('#2a4a6a66')
  })
})
