import { useLayoutEffect, useState, type RefObject } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { escapeRegex } from '#shared/text/regex-escaping'

type PreviewBlock = { element: HTMLElement; startLine: number; endLine: number }
type BlockText = { rendered: string; source: string; withoutSpaces: string }

const NOTHING_MOVED: ReadonlyMap<string, number> = new Map()

/** Quotes and rendered blocks put different spaces between cells, links and lines. */
function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, '')
}

const LETTER = '[\\p{L}\\p{M}\\p{N}_]'

/** Finds the quote with any spacing, but not "Cart" in "Cartoon". */
function wholeWordPattern(quote: string): RegExp {
  const text = Array.from(quote, escapeRegex).join('\\s*')
  return new RegExp(`(?<!${LETTER}(?=${LETTER}))${text}(?!(?<=${LETTER})${LETTER})`, 'u')
}

/** A note quotes the rendered text or the Markdown source, so a block is read as both. */
function readBlock(
  { element, startLine, endLine }: PreviewBlock,
  sourceLines: string[]
): BlockText {
  const rendered = document.createElement('div')
  rendered.append(element.cloneNode(true))
  // The note cards in a block repeat their quotes.
  rendered.querySelectorAll('.markdown-annotation-controls').forEach((node) => node.remove())
  const source = sourceLines.slice(startLine - 1, endLine).join('\n')
  return {
    rendered: rendered.textContent,
    source,
    withoutSpaces: `${withoutSpaces(rendered.textContent)}\n${withoutSpaces(source)}`
  }
}

/** Lines to show notes at whose saved block lost their quote, when exactly one other block has it. */
export function useMarkdownPreviewMovedNotes(
  comments: readonly DiffComment[],
  content: string,
  rootRef: RefObject<HTMLElement | null>,
  annotationsEnabled: boolean
): ReadonlyMap<string, number> {
  const [movedLines, setMovedLines] = useState(NOTHING_MOVED)
  useLayoutEffect(() => {
    const moved = new Map<string, number>()
    const root = rootRef.current
    // A large preview holds only the blocks near the viewport, so its notes keep their line.
    if (
      annotationsEnabled &&
      root &&
      comments.length > 0 &&
      !root.querySelector('[data-markdown-virtual-preview]')
    ) {
      const blocks = Array.from(
        root.querySelectorAll<HTMLElement>('[data-annotation-block-key]'),
        (element) => ({
          element,
          startLine: Number(element.dataset.sourceLine),
          endLine: Number(element.dataset.sourceEndLine)
        })
      )
      const sourceLines = content.split(/\r\n|\r|\n/)
      const texts = new Map<PreviewBlock, BlockText>()
      for (const { id, startLine: firstLine, lineNumber, selectedText } of comments) {
        const quote = withoutSpaces(selectedText ?? '')
        const saved = sourceLines.slice((firstLine ?? lineNumber) - 1, lineNumber).join('')
        // A parent list item, front matter and others have no block of their own.
        if (!quote || withoutSpaces(saved).includes(quote)) {
          continue
        }
        const hasQuote = (block: PreviewBlock, pattern?: RegExp): boolean => {
          const text = texts.get(block) ?? readBlock(block, sourceLines)
          texts.set(block, text)
          return (
            text.withoutSpaces.includes(quote) &&
            (!pattern || pattern.test(text.rendered) || pattern.test(text.source))
          )
        }
        const isAtLine = ({ startLine, endLine }: PreviewBlock): boolean =>
          startLine <= lineNumber && lineNumber <= endLine
        if (!blocks.some((block) => isAtLine(block) && hasQuote(block))) {
          const wholeWords = wholeWordPattern(quote)
          const found = blocks.filter((block) => hasQuote(block, wholeWords))
          const last = found.at(-1)
          // A quote block has the text of the paragraphs in it.
          if (last && found.every(({ element }) => element.contains(last.element))) {
            moved.set(id, last.endLine)
          }
        }
      }
    }
    setMovedLines((previous) =>
      previous.size === moved.size && [...moved].every(([id, line]) => previous.get(id) === line)
        ? previous
        : moved
    )
  }, [annotationsEnabled, comments, content, rootRef])
  return movedLines
}
