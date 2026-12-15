import { Editor } from '@tiptap/core'
import { describe, expect, it, vi } from 'vitest'
import {
  createMarkdownTokenizerStartCursor,
  registerMarkdownLookbehindTokenizerStart
} from '../../markdown/source-scanning/markdown-tokenizer-start'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createTiptapMarkedFacade } from '../document/tiptap-marked-facade'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import {
  createRichMarkdownInlineMathExtension,
  findRichMarkdownInlineMathStart,
  tokenizeRichMarkdownInlineMath
} from './rich-markdown-inline-math'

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

describe('rich Markdown inline math start cursors', () => {
  it('scans escaped dollars once per inline lexer call', () => {
    const facade = createTiptapMarkedFacade()
    const spyStart = vi.fn(findRichMarkdownInlineMathStart)
    facade.use({
      extensions: [
        {
          name: 'inlineMath',
          level: 'inline',
          start: registerMarkdownLookbehindTokenizerStart('$', spyStart, 1),
          tokenizer: tokenizeRichMarkdownInlineMath
        }
      ]
    })

    facade.lexer('a\\$ '.repeat(500))
    expect(spyStart).toHaveBeenCalledTimes(1)
  })

  it('keeps a miss or the next formula position across shrinking escaped-dollar suffixes', () => {
    const start = createRichMarkdownInlineMathExtension().config.markdownTokenizer?.start
    if (typeof start !== 'function') {
      throw new Error('Expected an inline math start function')
    }
    const escaped = 'a\\$ '
    const rejected = escaped.repeat(200)
    const miss = createMarkdownTokenizerStartCursor(start)
    expect(miss).not.toBe(start)
    for (let offset = 0; offset < rejected.length; offset += escaped.length) {
      expect(miss(rejected.slice(offset))).toBe(-1)
    }

    const prefix = escaped.repeat(50)
    const source = `${prefix}$x$`
    const match = createMarkdownTokenizerStartCursor(start)
    for (let offset = 0; offset <= prefix.length; offset += escaped.length) {
      expect(match(source.slice(offset))).toBe(prefix.length - offset)
    }
  })

  it('preserves escaped text and finds formulas after long runs of rejected dollars', () => {
    const { firstBlock, inlineMath } = readMarkdown('a\\$ '.repeat(2000))
    expect(inlineMath).toEqual([])
    expect(firstBlock?.textContent).toBe('a$ '.repeat(2000))
    expect(readMarkdown(`${'a\\$ '.repeat(1000)}$x$`).inlineMath).toEqual(['x'])
    expect(readMarkdown(`${'a$$ '.repeat(1000)}$y$`).inlineMath).toEqual(['y'])
  })

  it('isolates nested emphasis from the surrounding paragraph cursor', () => {
    const source = `**$x$** ${'a\\$ '.repeat(500)} **$y$**`
    expect(readMarkdown(source).inlineMath).toEqual(['x', 'y'])
    expect(readMarkdown('before **a\\$ b** then $z$').inlineMath).toEqual(['z'])
  })
})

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
