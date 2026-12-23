import type { Element, Root } from 'hast'
import { beforeAll, describe, expect, it } from 'vitest'
import { ensurePierreHighlightsLoaded } from '../syntax-highlighting/pierre-highlights-loader'
import {
  loadSyntaxLanguage,
  loadedSyntaxHighlighter
} from '../syntax-highlighting/syntax-highlighter'
import { getCodeFenceLanguageLabel } from '../../components/native-chat/markdown/code/code-fence-language-label'
import {
  getCodeBlockLanguageLabel,
  isKnownCodeBlockLanguage
} from '../../components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'
import { highlightMarkdownCodeSpans, rehypePierreHighlight } from './markdown-code-highlight'

beforeAll(async () => {
  await ensurePierreHighlightsLoaded()
})

function preCodeTree(language: string, code: string): { tree: Root; codeEl: Element } {
  const codeEl: Element = {
    type: 'element',
    tagName: 'code',
    properties: { className: [`language-${language}`] },
    children: [{ type: 'text', value: code }]
  }
  const tree: Root = {
    type: 'root',
    children: [{ type: 'element', tagName: 'pre', properties: {}, children: [codeEl] }]
  }
  return { tree, codeEl }
}

describe('highlightMarkdownCodeSpans', () => {
  it('leaves ansi fences as raw text', () => {
    expect(highlightMarkdownCodeSpans('ansi', '\u001b[31mred\u001b[0m\nok')).toBeNull()
  })

  it('highlights code spans that reconstruct the source', () => {
    const code = 'const x: number = 1\r\nexport { x }'
    const spans = highlightMarkdownCodeSpans('ts', code)
    expect(spans?.[0]).toEqual({
      text: 'const ',
      style: '--orca-hl-light:#0000ff;--orca-hl-dark:#569cd6'
    })
    expect(spans?.[3]).toEqual({
      text: 'number ',
      style: '--orca-hl-light:#267f99;--orca-hl-dark:#4ec9b0'
    })
    expect(spans?.map((span) => span.text).join('')).toBe(code)
  })

  it.each(['ets', 'arkts'])(
    'highlights %s fences via the TypeScript fallback without rewriting source text',
    async (fenceLang) => {
      const code = 'struct Counter {\n  const count: number = 1\n}'
      const spans = highlightMarkdownCodeSpans(fenceLang, code)
      expect(spans?.map((span) => span.text).join('')).toBe(code)
      expect(spans?.some((span) => span.text.includes('const') && Boolean(span.style))).toBe(true)

      await expect(loadSyntaxLanguage(fenceLang)).resolves.toBe('ready')
      const highlighter = loadedSyntaxHighlighter(fenceLang)
      const result = highlighter?.(code, 'dark')
      expect(result?.outcome).toBe('ok')
      expect(result?.lines[0]?.map((token) => token.content).join('')).toBe('struct Counter {')
      expect(
        result?.lines[1]?.some((token) => token.content.trim() === 'const' && token.color)
      ).toBe(true)
      expect(getCodeFenceLanguageLabel(fenceLang)).toBe('ArkTS')
      expect(getCodeBlockLanguageLabel(fenceLang)).toBe('ArkTS')
      expect(isKnownCodeBlockLanguage(fenceLang)).toBe(false)
    }
  )
})

describe('rehypePierreHighlight', () => {
  it('keeps mermaid fences as a single text node for the preview diagram', () => {
    const code = 'graph TD\n  A --> B'
    const { tree, codeEl } = preCodeTree('mermaid', code)
    rehypePierreHighlight()(tree)
    expect(codeEl.children).toEqual([{ type: 'text', value: code }])
  })

  it('replaces highlighted fences with spans', () => {
    const { tree, codeEl } = preCodeTree('ts', 'const x = 1')
    rehypePierreHighlight()(tree)
    expect(codeEl.children.some((child) => child.type === 'element')).toBe(true)
  })
})
