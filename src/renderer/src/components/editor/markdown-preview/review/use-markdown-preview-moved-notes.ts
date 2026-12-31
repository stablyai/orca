import { useLayoutEffect, useState, type RefObject } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'

type PreviewBlock = { element: HTMLElement; startLine: number; endLine: number }
type BlockText = { original: string; text: string; wordEdges?: Uint8Array }

const NOTHING_MOVED: ReadonlyMap<string, number> = new Map()

// Scripts written without spaces, with their long-vowel and voicing marks: a quote can start or end at any letter.
const UNSPACED = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u30fc\uff70\uff9e\uff9f\u3099\u309a]`
const WORD_OR_MARK = new RegExp(
  String.raw`${UNSPACED}|(?:(?!${UNSPACED})[\p{L}\p{M}\p{N}_])+|\S`,
  'gu'
)

/** Quotes and rendered blocks put different spaces between cells, links and lines. */
function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, '')
}

/** Marks the places in the text without spaces that are not inside a word. */
function readWordEdges({ original, text }: BlockText): Uint8Array {
  let end = 0
  const edges = new Uint8Array(text.length + 1)
  edges[end] = 1
  for (const [token] of original.matchAll(WORD_OR_MARK)) {
    end += token.length
    edges[end] = 1
  }
  return edges
}

/** Knuth-Morris-Pratt: `includes` and a search restarted per match can take seconds on a long repetitive quote. */
function hasQuote(
  text: string,
  quote: string,
  accepts: (start: number, end: number) => boolean = () => true
): boolean {
  // Most blocks are too short or lack its first characters, so they skip building the table.
  if (quote.length > text.length || !text.includes(quote.slice(0, 32))) {
    return false
  }
  const fallback = new Int32Array(quote.length)
  const extendMatch = (length: number, unit: string): number => {
    let matched = length
    while (matched > 0 && quote[matched] !== unit) {
      matched = fallback[matched - 1]
    }
    return quote[matched] === unit ? matched + 1 : 0
  }
  for (let index = 1; index < quote.length; index++) {
    fallback[index] = extendMatch(fallback[index - 1], quote[index])
  }
  let matched = 0
  for (let end = 1; end <= text.length; end++) {
    matched = extendMatch(matched, text[end - 1])
    if (matched === quote.length && accepts(end - matched, end)) {
      return true
    }
  }
  return false
}

/** Finds the quote with any spacing, but not "Cart" in "Cartoon". */
function hasWholeWords(block: BlockText, quote: string): boolean {
  return hasQuote(block.text, quote, (start, end) => {
    const edges = (block.wordEdges ??= readWordEdges(block))
    return edges[start] === 1 && edges[end] === 1
  })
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
        if (!quote || hasQuote(withoutSpaces(saved), quote)) {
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
            (block) => isAtLine(block) && textsOf(block).some(({ text }) => hasQuote(text, quote))
          )
        ) {
          const found = blocks.filter((block) =>
            textsOf(block).some((text) => hasWholeWords(text, quote))
          )
          const last = found.at(-1)
          // A quote block has the text of the paragraphs in it. A <details> section clips the note rail.
          if (
            last &&
            !last.element.closest('details') &&
            found.every(({ element }) => element.contains(last.element))
          ) {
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
