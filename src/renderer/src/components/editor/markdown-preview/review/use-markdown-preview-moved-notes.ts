import { useLayoutEffect, useState, type RefObject } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'

type PreviewBlock = { element: HTMLElement; startLine: number; endLine: number }
type BlockText = { original: string; text: string; wordEdges?: Set<number> }

const NOTHING_MOVED: ReadonlyMap<string, number> = new Map()

/** Quotes and rendered blocks put different spaces between cells, links and lines. */
function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, '')
}

/** Places in the text without spaces that are not inside a word. */
function readWordEdges(original: string): Set<number> {
  let end = 0
  const edges = new Set([end])
  for (const [token] of original.matchAll(/[\p{L}\p{M}\p{N}_]+|\S/gu)) {
    end += token.length
    edges.add(end)
  }
  return edges
}

/** Finds the quote with any spacing, but not "Cart" in "Cartoon". */
function hasWholeWords(block: BlockText, quote: string): boolean {
  let start = block.text.indexOf(quote)
  if (start === -1) {
    return false
  }
  const edges = (block.wordEdges ??= readWordEdges(block.original))
  while (start !== -1 && !(edges.has(start) && edges.has(start + quote.length))) {
    start = block.text.indexOf(quote, start + 1)
  }
  return start !== -1
}

/** A note quotes the rendered text or the Markdown source, so a block is read as both. */
function readBlock(
  { element, startLine, endLine }: PreviewBlock,
  sourceLines: string[]
): BlockText[] {
  const rendered = document.createElement('div')
  rendered.append(element.cloneNode(true))
  // The note cards in a block repeat their quotes.
  rendered.querySelectorAll('.markdown-annotation-controls').forEach((node) => node.remove())
  // Cells render with nothing between them, so their words would join.
  rendered.querySelectorAll('th, td').forEach((cell) => cell.append(' '))
  const source = sourceLines.slice(startLine - 1, endLine).join('\n')
  return [rendered.textContent, source].map((original) => ({
    original,
    text: withoutSpaces(original)
  }))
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
      const texts = new Map<PreviewBlock, BlockText[]>()
      for (const { id, startLine: firstLine, lineNumber, selectedText } of comments) {
        const quote = withoutSpaces(selectedText ?? '')
        const saved = sourceLines.slice((firstLine ?? lineNumber) - 1, lineNumber).join('')
        // A parent list item, front matter and others have no block of their own.
        if (!quote || withoutSpaces(saved).includes(quote)) {
          continue
        }
        const textsOf = (block: PreviewBlock): BlockText[] => {
          const blockTexts = texts.get(block) ?? readBlock(block, sourceLines)
          texts.set(block, blockTexts)
          return blockTexts
        }
        const isAtLine = ({ startLine, endLine }: PreviewBlock): boolean =>
          startLine <= lineNumber && lineNumber <= endLine
        if (
          !blocks.some(
            (block) => isAtLine(block) && textsOf(block).some(({ text }) => text.includes(quote))
          )
        ) {
          const found = blocks.filter((block) =>
            textsOf(block).some((text) => hasWholeWords(text, quote))
          )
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
