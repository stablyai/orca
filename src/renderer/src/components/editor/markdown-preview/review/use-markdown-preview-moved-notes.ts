import { useLayoutEffect, useState, type RefObject } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { mapDiffCommentDraftThroughEdit } from '../../../diff-comments/diff-comment-draft-remap'

type PreviewBlock = { element: Element; startLine: number; endLine: number }

const MAX_SEARCHED_QUOTE_LENGTH = 200
// A shorter quote turns up inside other words: "Cart" in "Cartoon".
const MIN_PARTIAL_QUOTE_LENGTH = 12

type NotePlace = {
  line: number
  /** Where its text was before it went, to go back to: a program may be writing the file anew. */
  before?: { line: number; content: string }
}
/** The places of notes that aren't shown at their saved line. */
type NotePlaces = ReadonlyMap<string, NotePlace>

/** `content` is what the places belong to; null while there are no notes. */
type PlacedNotes = { content: string | null; places: NotePlaces }

const NO_PLACES: NotePlaces = new Map()
const NOTHING_PLACED: PlacedNotes = { content: null, places: NO_PLACES }

function splitLines(content: string): string[] {
  return content.split(/\r\n|\r|\n/)
}

/** Moves notes along with the lines added or removed above them, so the first render mostly fits. */
function moveNotes(comments: readonly DiffComment[], places: NotePlaces, from: string, to: string) {
  const knownLines = new Map<string, string[]>()
  const linesOf = (content: string): string[] => {
    const lines = knownLines.get(content) ?? splitLines(content)
    knownLines.set(content, lines)
    return lines
  }
  const moveLine = (lineNumber: number, content: string): number | undefined =>
    mapDiffCommentDraftThroughEdit({ lineNumber }, linesOf(content), linesOf(to))?.lineNumber
  // Past the last line with text there is no block to show a note at.
  const lastLine = linesOf(to.trimEnd()).length
  const moved = new Map<string, NotePlace>()
  for (const { id, lineNumber } of comments) {
    const { line: shownLine, before } = places.get(id) ?? { line: lineNumber }
    const returned = before && moveLine(before.line, before.content)
    // A file too short to hold the old place is still being written, so nothing in it counts.
    const isCut = before && linesOf(from.trimEnd()).length < before.line
    const line = returned ?? (isCut ? before.line : moveLine(shownLine, from))
    const newLine = Math.min(line ?? shownLine, lastLine)
    if (line === undefined) {
      moved.set(id, { line: newLine, before: before ?? { line: shownLine, content: from } })
    } else if (newLine !== lineNumber || (before && !returned)) {
      moved.set(id, { line: newLine, before: returned ? undefined : before })
    }
  }
  return moved
}

function isSamePlacement(left: NotePlaces, right: NotePlaces): boolean {
  return (
    left.size === right.size &&
    Array.from(left).every(([id, { line }]) => right.get(id)?.line === line)
  )
}

/** Quotes and rendered blocks put different spaces between cells, links and lines. */
function withoutSpaces(text: string): string {
  return text.replace(/\s+/g, '')
}

/** The blocks notes can sit on, in document order; a quote block gives way to the paragraphs in it. */
function readBlocks(root: HTMLElement): PreviewBlock[] {
  const blocks = Array.from(root.querySelectorAll('[data-annotation-block-key]'), (element) => ({
    element,
    startLine: Number(element.getAttribute('data-source-line')),
    endLine: Number(element.getAttribute('data-source-end-line'))
  }))
  return blocks.filter(({ element }, index) => {
    const next = blocks[index + 1]
    return !next || !element.contains(next.element)
  })
}

/** A note quotes the rendered text or the Markdown source, so a block is searched as both. */
function readBlockText({ element, startLine, endLine }: PreviewBlock, sourceLines: string[]) {
  const rendered = Array.from(element.childNodes)
    // The note cards in the block repeat their quotes.
    .filter((node) => !(node instanceof Element && node.matches('.markdown-annotation-controls')))
    .map((node) => node.textContent)
    .join('')
  const source = sourceLines.slice(startLine - 1, endLine).join('')
  return `\n${withoutSpaces(rendered)}\n${withoutSpaces(source)}\n`
}

/** The end of a quote, where its note sits. Bounded, or long quotes make repetitive files slow to search. */
function searchableQuote(text: string): string {
  return withoutSpaces(text).slice(-MAX_SEARCHED_QUOTE_LENGTH)
}

/** The block a quote is all of, else one holding it; the nearest to block `home` when several do. */
function findQuote(text: string, home: number, texts: readonly string[], allText: string) {
  let quote = `\n${text}\n`
  if (!text || !allText.includes(quote)) {
    quote = text
    if (quote.length < MIN_PARTIAL_QUOTE_LENGTH || !allText.includes(quote)) {
      return null
    }
  }
  let distance = 0
  while (!texts[home + distance]?.includes(quote) && !texts[home - distance]?.includes(quote)) {
    distance += 1
  }
  return texts[home + distance]?.includes(quote) ? home + distance : home - distance
}

/** Corrects where notes are shown: at the block with their quote, else at the one nearest to `shown`. */
function correctPlaces(
  comments: readonly DiffComment[],
  shown: NotePlaces,
  content: string,
  root: HTMLElement
): NotePlaces {
  const blocks = readBlocks(root)
  if (blocks.length === 0) {
    return shown
  }
  const sourceLines = splitLines(content)
  const knownTexts = new Map<number, string>()
  const textOf = (index: number): string => {
    const text = knownTexts.get(index) ?? readBlockText(blocks[index], sourceLines)
    knownTexts.set(index, text)
    return text
  }
  let texts: string[] | undefined
  let allText = ''
  const corrected = new Map<string, NotePlace>()
  for (const { id, lineNumber, selectedText = '' } of comments) {
    const { line: shownLine, before } = shown.get(id) ?? { line: lineNumber }
    const following = blocks.findIndex((block) => block.endLine >= shownLine)
    const home = following === -1 ? blocks.length - 1 : following
    const quote = searchableQuote(selectedText)
    let index = home
    if (quote && !textOf(home).includes(quote)) {
      texts ??= blocks.map((_, blockIndex) => textOf(blockIndex))
      allText ||= texts.join('')
      // A quote over several blocks belongs to its last one, where its saved line is.
      const lastLine = searchableQuote(selectedText.trimEnd().split('\n').at(-1) ?? '')
      index =
        findQuote(quote, home, texts, allText) ?? findQuote(lastLine, home, texts, allText) ?? home
    }
    const { startLine, endLine } = blocks[index]
    const line = shownLine < startLine || shownLine > endLine ? endLine : shownLine
    if (line !== lineNumber || before) {
      corrected.set(id, { line, before })
    }
  }
  return corrected
}

/**
 * Where to show saved notes after the file changed: beside their quoted text, else at the block
 * nearest to their line. The notes themselves keep their line.
 */
export function useMarkdownPreviewMovedNotes({
  comments,
  displayedContent,
  enabled,
  rootRef
}: {
  comments: readonly DiffComment[]
  /** What the blocks on screen were rendered from; a large preview shows a change later. */
  displayedContent: string
  enabled: boolean
  rootRef: RefObject<HTMLElement | null>
}): NotePlaces {
  const [placed, setPlaced] = useState<PlacedNotes>(NOTHING_PLACED)
  let { places } = placed
  // Without notes there is nothing to follow, and a change costs nothing extra.
  const content = comments.length > 0 ? displayedContent : null
  if (placed.content !== content) {
    places =
      placed.content === null || content === null
        ? NO_PLACES
        : moveNotes(comments, places, placed.content, content)
    setPlaced({ content, places })
  }
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!enabled || !root || content === null) {
      return
    }
    // A large preview holds only the blocks near the viewport.
    if (root.querySelector('[data-markdown-virtual-preview]')) {
      return
    }
    const corrected = correctPlaces(comments, places, content, root)
    if (!isSamePlacement(places, corrected)) {
      setPlaced({ content, places: corrected })
    }
  }, [comments, content, enabled, places, rootRef])
  return places
}
