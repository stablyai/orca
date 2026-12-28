import { useLayoutEffect, useState, type RefObject } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'

type PreviewBlock = { element: HTMLElement; startLine: number; endLine: number }

const NOTHING_MOVED: ReadonlyMap<string, number> = new Map()

/** Quotes and rendered blocks put different spaces between cells, links and lines. */
function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, '')
}

/** A note quotes the rendered text or the Markdown source, so a block is read as both. */
function readBlock({ element, startLine, endLine }: PreviewBlock, sourceLines: string[]): string {
  const rendered = document.createElement('div')
  rendered.append(element.cloneNode(true))
  // The note cards in a block repeat their quotes.
  rendered.querySelectorAll('.markdown-annotation-controls').forEach((node) => node.remove())
  const source = sourceLines.slice(startLine - 1, endLine).join('')
  return `${withoutSpaces(rendered.textContent)}\n${withoutSpaces(source)}`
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
      const texts = new Map<PreviewBlock, string>()
      for (const { id, startLine: firstLine, lineNumber, selectedText } of comments) {
        const quote = withoutSpaces(selectedText ?? '')
        const saved = sourceLines.slice((firstLine ?? lineNumber) - 1, lineNumber).join('')
        // A parent list item, front matter and others have no block of their own.
        if (!quote || withoutSpaces(saved).includes(quote)) {
          continue
        }
        const hasQuote = (block: PreviewBlock): boolean => {
          const text = texts.get(block) ?? readBlock(block, sourceLines)
          texts.set(block, text)
          return text.includes(quote)
        }
        const isAtLine = ({ startLine, endLine }: PreviewBlock): boolean =>
          startLine <= lineNumber && lineNumber <= endLine
        if (!blocks.some((block) => isAtLine(block) && hasQuote(block))) {
          const found = blocks.filter(hasQuote)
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
