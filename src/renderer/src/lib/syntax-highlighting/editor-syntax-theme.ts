import type { Theme, ThemeSyntaxSettings } from '@pierre/highlights/core'
import type { PluginMonacoTheme } from '../editor/appearance/plugin-monaco-theme'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import {
  buildMarkdownRulesFromPierreTheme,
  PIERRE_TOKEN_TO_SCOPE,
  withBuiltInMarkdownRules
} from '../monaco-languages/markdown-monaco-theme-rules'
import type { SyntaxColorScheme } from './syntax-color-scheme'

const palettes = new WeakMap<PluginMonacoTheme, Theme>()

export function editorSyntaxTheme(
  theme: PluginMonacoTheme,
  themes: Record<SyntaxColorScheme, Theme>
): Theme {
  const cached = palettes.get(theme)
  if (cached) {
    return cached
  }
  const base = theme.data.base === 'vs' ? 'light' : 'dark'
  const builtIn = buildMarkdownRulesFromPierreTheme(themes[base])
  const { colors, rules } = withBuiltInMarkdownRules(theme.data, builtIn)
  const byToken = new Map<string, (typeof rules)[number]>()
  for (const rule of rules) {
    if (rule.token.startsWith(PIERRE_TOKEN_PREFIX)) {
      byToken.set(rule.token, { ...byToken.get(rule.token), ...rule })
    }
  }

  // 편집기와 같은 마크다운 범위를 따라 글자색과 서체를 각각 가장 구체적인 규칙에서 찾는다.
  const syntax: Record<string, ThemeSyntaxSettings> = {}
  for (const [name, scope] of PIERRE_TOKEN_TO_SCOPE) {
    const token = `${PIERRE_TOKEN_PREFIX}${scope}`
    let foreground: string | undefined
    let fontStyle: string | undefined
    for (let end = token.length; end > 0; end = token.lastIndexOf('.', end - 1)) {
      const rule = byToken.get(token.slice(0, end))
      foreground ??= rule?.foreground
      fontStyle ??= rule?.fontStyle
    }
    syntax[name] = {
      color: foreground,
      ...(fontStyle?.includes('italic') ? { font_style: 'italic' } : {}),
      ...(fontStyle?.includes('bold') ? { font_weight: 700 } : {})
    }
  }
  const palette: Theme = {
    name: theme.name,
    appearance: base,
    style: {
      'editor.foreground': colors['editor.foreground'],
      'editor.background': colors['editor.background'],
      syntax
    }
  }
  palettes.set(theme, palette)
  return palette
}
