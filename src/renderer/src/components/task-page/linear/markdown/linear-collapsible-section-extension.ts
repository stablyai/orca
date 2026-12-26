import { Extension, type AnyExtension } from '@tiptap/core'
import { registerMarkdownLookbehindTokenizerStart } from '@/components/editor/markdown/source-scanning/markdown-tokenizer-start'
import type { DetailsHtmlToken } from '@/components/editor/rich-markdown/details/details-markdown-html'
import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '../../../../../../shared/markdown/markdown-fence-scanner'

const TITLE_LINE = /^ {0,3}\+\+\+[ \t]+(\S[^\r\n]*)/
const CLOSING_LINE = /^ {0,3}\+\+\+[ \t]*$/m

type LinearSection = { raw: string; title: string; body: string }

function matchSection(source: string): LinearSection | null {
  // Marked asks at every block, so most calls must stop here.
  const opening = TITLE_LINE.exec(source)
  if (!opening || !CLOSING_LINE.test(source)) {
    return null
  }
  const fence = createMarkdownFenceTracker()
  let depth = 0
  for (let start = 0; start < source.length;) {
    const end = findMarkdownLineEnd(source, start)
    const next = skipMarkdownLineBreak(source, end)
    if (!fence.consumeRange(source, start, end) && !fence.insideFence) {
      const line = source.slice(start, end)
      if (TITLE_LINE.test(line)) {
        depth += 1
      } else if (CLOSING_LINE.test(line)) {
        depth -= 1
      }
      if (depth === 0) {
        const body = source.slice(opening[0].length, start)
        return { raw: source.slice(0, next), title: opening[1].trim(), body }
      }
    }
    start = next
  }
  return null
}

// Reads Linear's `+++ Title` … `+++` as the editor's own toggle block.
const LinearCollapsibleSection = Extension.create({
  name: 'linearCollapsibleSection',
  markdownTokenizer: {
    name: 'linearCollapsibleSection',
    level: 'block',
    // Marked passes source.slice(1), so offset 0 may be mid-line, as in `C+++ and`.
    start: registerMarkdownLookbehindTokenizerStart(
      '+++',
      (source) => source.search(/(?<=[\n\r] {0,3})\+\+\+[ \t]+\S/),
      4
    ),
    tokenize(source, _tokens, lexer): DetailsHtmlToken | undefined {
      const section = matchSection(source)
      const bodyTokens = section ? lexer.blockTokens(section.body) : []
      // In a list item Marked returns bare text, which a toggle body cannot hold.
      if (!section || bodyTokens.some((token) => token.type === 'text')) {
        return undefined
      }
      return {
        type: 'details',
        raw: section.raw,
        block: true,
        attributes: {},
        summaryTokens: lexer.inlineTokens(section.title),
        bodyTokens
      }
    }
  }
})

/** Linear shows `<details>` tags as text, so every toggle in a Linear description saves as `+++`. */
export function withLinearCollapsibleSections(extensions: AnyExtension[]): AnyExtension[] {
  return [
    ...extensions.map((extension) =>
      extension.type === 'node' && extension.name === 'details'
        ? extension.extend({
            renderMarkdown: (node, helpers, { index, parentType }) => {
              const [summary, content] = node.content ?? []
              const title = helpers.renderChildren(summary?.content ?? [], '')
              const body = helpers.renderChildren(content?.content ?? [], '\n\n').trim()
              // List items join blocks with one line break, which would glue the title to the text above.
              const gap = index > 0 && /^(list|task)Item$/.test(parentType ?? '') ? '\n' : ''
              // A bare `+++` would close a section instead of opening one.
              return `${gap}+++ ${title.replace(/\s+/g, ' ').trim() || 'Details'}\n\n${body}\n\n+++`
            }
          })
        : extension
    ),
    LinearCollapsibleSection
  ]
}
