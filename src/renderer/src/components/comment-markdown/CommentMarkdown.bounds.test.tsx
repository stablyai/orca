// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import CommentMarkdown from './CommentMarkdown'
import { splitMarkdownTopLevelBlocks, type MarkdownBlockSplit } from './markdown-top-level-blocks'
import { MARKDOWN_LITERAL_TEXT_CLASS } from '../../../../shared/markdown/markdown-parse-bounds'

afterEach(cleanup)

function renderSsr(content: string): string {
  return renderToStaticMarkup(
    createElement(CommentMarkdown, {
      content,
      growing: false,
      math: true,
      unknownHtmlAsText: true,
      singleTildeStrikethrough: false
    })
  )
}

describe('CommentMarkdown renderer, SSR, and live splitter parse bounds', () => {
  it('renders runaway unbroken replies and both nested audit bypasses as unkerned literal spans in SSR and streaming', () => {
    const payload = '[a]('.repeat(2_000)
    const cases = [
      ['unbroken reply', 'AV.VVx'.repeat(500), 'AV.VVx'.repeat(500)],
      ['tab-expanded nested list', `-\t- foo\n\n        ${payload}`, payload],
      ['fence inside quoted list item', `- > \`\`\`\n  > \`\`\`\n  > ${payload}`, payload]
    ] as const

    for (const [, source, expectedText] of cases) {
      const ssrHtml = renderSsr(source)
      expect(ssrHtml).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
      expect(ssrHtml).toContain('font-kerning:none')
      expect(ssrHtml).toContain(expectedText)

      const view = render(
        <CommentMarkdown
          content={source}
          growing
          math
          unknownHtmlAsText
          singleTildeStrikethrough={false}
        />
      )
      const literalSpan = view.container.querySelector(`.${MARKDOWN_LITERAL_TEXT_CLASS}`)
      expect(literalSpan?.textContent).toBe(expectedText)
      expect(literalSpan?.getAttribute('style')).toContain('font-kerning: none')
      cleanup()
    }
  })

  it('marks literalText blocks during incremental streaming splits on both nested audit bypasses', () => {
    const bypasses = [
      `-\t- foo\n\n        ${'[a]('.repeat(1_000)}`,
      `- > \`\`\`\n  > \`\`\`\n  > ${'[a]('.repeat(1_000)}`
    ]
    for (const source of bypasses) {
      let previous: MarkdownBlockSplit | null = null
      for (let end = 257; end < source.length; end += 257) {
        previous = splitMarkdownTopLevelBlocks(source.slice(0, end), previous, true)
      }
      previous = splitMarkdownTopLevelBlocks(source, previous, true)
      expect(previous.blocks.some((block) => block.literalText)).toBe(true)
    }
  })

  it('updates literalText when a non-math wholeDocument grows into a runaway reply', () => {
    const chunk1 = '[ref]: https://example.com\n\nhello'
    const first = splitMarkdownTopLevelBlocks(chunk1, null, false)
    expect(first.whole).toBe(true)
    expect(first.blocks[0]?.literalText).toBeUndefined()

    const chunk2 = `${chunk1}\n\n${'AV.VVx'.repeat(1_000)}`
    const second = splitMarkdownTopLevelBlocks(chunk2, first, false)
    expect(second.whole).toBe(true)
    expect(second.blocks[0]?.literalText).toBe(true)
  })

  it('renders fenced code blocks after table hints without crashing and bounds file:// runaway URLs', () => {
    const colonDashFence = `Note :- see below\n\n\`\`\`\n${'a|'.repeat(260)}\n\`\`\``
    const html = renderSsr(colonDashFence)
    expect(html).toContain('<pre ')
    expect(html).toContain('<code ')
    expect(html).not.toContain(MARKDOWN_LITERAL_TEXT_CLASS)

    const fileRunaway = renderSsr(`file://${'AV.VVx'.repeat(2_600)}`)
    expect(fileRunaway).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
    expect(fileRunaway).toContain('font-kerning:none')

    const smuggled = `<a title="[">](/${'*x'.repeat(250)}) `.repeat(45)
    const smuggledSplit = splitMarkdownTopLevelBlocks(smuggled, null, true)
    expect(smuggledSplit.blocks.some((block) => block.literalText)).toBe(true)
  })

  it('matches reopened SSR strong and literal counts when streaming column-1, indented, and BOM delimiter-heavy paragraphs', () => {
    const cases = [
      ['column-1', '', `${'**word** '.repeat(60)}\n\n`, 12],
      ['indented', '', ` ${'**word** '.repeat(60)}\n\n`, 12],
      ['leading-bom', '\uFEFF', `${'**word** '.repeat(60)}\n\n`, 12]
    ] as const
    for (const [, prefix, para, count] of cases) {
      let content = `${prefix}${para}`
      const view = render(
        <CommentMarkdown
          content={content}
          growing
          math
          unknownHtmlAsText
          singleTildeStrikethrough={false}
        />
      )
      for (let i = 1; i < count; i++) {
        content += para
        view.rerender(
          <CommentMarkdown
            content={content}
            growing
            math
            unknownHtmlAsText
            singleTildeStrikethrough={false}
          />
        )
      }
      const reopenedHtml = renderSsr(content)
      const streamedStrongs = view.container.querySelectorAll('strong').length
      const streamedLiterals = view.container.querySelectorAll(
        `.${MARKDOWN_LITERAL_TEXT_CLASS}`
      ).length
      const reopenedStrongs = reopenedHtml.match(/<strong>/g)?.length ?? 0
      const reopenedLiterals =
        reopenedHtml.match(new RegExp(MARKDOWN_LITERAL_TEXT_CLASS, 'g'))?.length ?? 0
      expect(streamedStrongs).toBe(reopenedStrongs)
      expect(streamedLiterals).toBe(reopenedLiterals)
      cleanup()
    }

    // Preserving unchanged block identity without a cached tree avoids reparsing BOM streams on tail appends.
    const bomPrefix = `\uFEFF**prefix**\n\n${'word '.repeat(500)}\n\ntail`
    const split1 = splitMarkdownTopLevelBlocks(bomPrefix, null, true)
    const split2 = splitMarkdownTopLevelBlocks(`${bomPrefix} more`, split1, true)
    const split3 = splitMarkdownTopLevelBlocks(`${bomPrefix} more again`, split2, true)
    expect(split3.blocks[1]).toBe(split2.blocks[1])
  })

  it('preserves ordinary indented code, long bold lists, long tables, and escapes hostile HTML in SSR', () => {
    const indented = renderSsr(`    ${'x'.repeat(1_100)}`)
    expect(indented).toContain('<pre ')
    expect(indented).toContain('<code ')
    expect(indented).not.toContain(MARKDOWN_LITERAL_TEXT_CLASS)

    const list = renderSsr('- **Item** data\n'.repeat(129))
    expect(list.match(/<strong>Item<\/strong>/g)?.length).toBe(129)
    expect(list).not.toContain(MARKDOWN_LITERAL_TEXT_CLASS)

    const table = renderSsr(
      `| Col A | Col B |\n| --- | --- |\n${'| **Bold** | `code` |\n'.repeat(86)}`
    )
    expect(table).toContain('<table ')
    expect(table).toContain('</table>')
    expect(table.match(/<strong>Bold<\/strong>/g)?.length).toBe(86)
    expect(table).not.toContain(MARKDOWN_LITERAL_TEXT_CLASS)

    const htmlImg = renderSsr(
      `See <img src="data:image/png;base64,${'A'.repeat(300_000)}" alt="screen">`
    )
    expect(htmlImg).toContain('<img ')
    expect(htmlImg).not.toContain(MARKDOWN_LITERAL_TEXT_CLASS)

    const htmlBracketBypass = renderSsr(
      `<a title="[">](data:image/png;base64,${'A'.repeat(700_000)})`
    )
    expect(htmlBracketBypass).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
    expect(htmlBracketBypass).toContain('font-kerning:none')

    const hostile = `${'AV.VVx'.repeat(300)} <script>alert(1)</script><img src=x onerror=alert(1)>`
    const escaped = renderSsr(hostile)
    expect(escaped).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
    expect(escaped).not.toContain('<script')
    expect(escaped).not.toContain('<img')
    expect(escaped).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(escaped).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})
