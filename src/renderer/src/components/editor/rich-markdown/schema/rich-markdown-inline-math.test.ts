import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function readMarkdown(source: string) {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    const inlineMath: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'inlineMath') {
        inlineMath.push(node.attrs.latex)
      }
    })
    return { inlineMath, firstBlock: editor.state.doc.firstChild, markdown: editor.getMarkdown() }
  } finally {
    editor.destroy()
  }
}

describe('rich Markdown inline math beside currency', () => {
  it('keeps both prices and the spaces between them when opening and saving prose', () => {
    const source = 'The storm caused $70 billion in damage, and the radio cost $300 at retail.'
    const { firstBlock, inlineMath, markdown } = readMarkdown(source)
    expect(inlineMath).toEqual([])
    expect(firstBlock?.type.name).toBe('paragraph')
    expect(firstBlock?.textContent).toBe(source)
    expect(markdown).toBe(source)
  })

  it('leaves prices, shell variables, code and double dollars out of inline math', () => {
    for (const source of [
      'Between $5 & $10.',
      'Costs $5-$10.',
      '$ 5 + 5 $',
      '$5 + tax $',
      '$HOME and $PATH',
      '$5 mol x^2$',
      'Spend $5 on `code` and $10',
      'foo $$x^2$$ bar'
    ]) {
      expect(readMarkdown(source).inlineMath, source).toEqual([])
    }
  })

  it('recognizes formulas on the same line as currency', () => {
    expect(readMarkdown('$5 for x_1 and ($y$)').inlineMath).toEqual(['y'])
    expect(readMarkdown('$5 + tax $ and $x$').inlineMath).toEqual(['x'])
    const verdict = String.raw`Verdict: max KKT $4.3 \times 10^{-8}$, Li residual $1.5 \times 10^{-14}$ mol/L, genuine ~$180/t upside`
    expect(readMarkdown(verdict).inlineMath).toEqual([
      String.raw`4.3 \times 10^{-8}`,
      String.raw`1.5 \times 10^{-14}`
    ])
  })

  it('preserves TeX commands, escaped dollars and block math', () => {
    expect(readMarkdown('$x + y$').inlineMath).toEqual(['x + y'])
    expect(readMarkdown('$E = mc^2$').inlineMath).toEqual(['E = mc^2'])
    expect(readMarkdown(String.raw`$5 \text{a {b {c}} mol}$`).inlineMath).toEqual([
      String.raw`5 \text{a {b {c}} mol}`
    ])
    expect(readMarkdown(String.raw`$\$5 + \$3$`).inlineMath).toEqual([String.raw`\$5 + \$3`])
    const { firstBlock } = readMarkdown('$$\nx^2 + y^2\n$$')
    expect(firstBlock?.type.name).toBe('blockMath')
    expect(firstBlock?.attrs.latex).toBe('x^2 + y^2')
  })
})
