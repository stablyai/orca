import { describe, expect, it } from 'vitest'
import { MarkdownPreviewDocumentEngine } from './markdown-preview-document-engine'

describe('MarkdownPreviewDocumentEngine search grouping', () => {
  it('counts a match spanning inline boundaries once per group, like the DOM search', async () => {
    const engine = new MarkdownPreviewDocumentEngine()
    engine.load('**set**up setup')
    const result = await engine.search('setup')
    expect(result).not.toBeNull()
    // The block text is "setup setup": the worker counts the first "setup" too,
    // or document-only reveal targets the wrong range in this block.
    expect(result!.matches.map((match) => match.occurrence)).toEqual([0, 1])
  })

  it('searches raw HTML sibling divs separately, like the DOM search', async () => {
    const engine = new MarkdownPreviewDocumentEngine()
    engine.load('<ul><li><div>a</div><div>b</div></li></ul>')
    expect((await engine.search('ab'))!.matches).toEqual([])
    expect((await engine.search('a'))!.matches).toEqual([{ block: 0, occurrence: 0 }])
    expect((await engine.search('b'))!.matches).toEqual([{ block: 0, occurrence: 0 }])
  })

  it('keeps blockquote paragraphs as separate groups', async () => {
    const engine = new MarkdownPreviewDocumentEngine()
    engine.load('> hello\n>\n> world')
    expect((await engine.search('helloworld'))!.matches).toEqual([])
    expect((await engine.search('hello'))!.matches).toEqual([{ block: 0, occurrence: 0 }])
    expect((await engine.search('world'))!.matches).toEqual([{ block: 0, occurrence: 0 }])
  })

  it('flushes pending text before indexing inline code', async () => {
    const engine = new MarkdownPreviewDocumentEngine()
    engine.load('<p>fo<code>x</code>o</p>')
    expect((await engine.search('foo'))!.matches).toEqual([])
    expect((await engine.search('x'))!.matches).toEqual([{ block: 0, occurrence: 0 }])
  })
})
