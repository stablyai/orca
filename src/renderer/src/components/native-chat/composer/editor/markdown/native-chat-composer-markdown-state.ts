import type { EditorState, Transaction } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import {
  readMarkdownSyntax,
  type MarkdownBlocks,
  type MarkdownChunk,
  type MarkdownSyntax
} from './native-chat-composer-markdown-syntax'
import { promptTextIndex, type PromptTextIndex } from './native-chat-composer-text-index'
import type { ComposerCodeHighlights } from './native-chat-composer-code-highlights'
import { chunkDecorations, framedCodeLines } from './native-chat-composer-markdown-decorations'

export type Styling = {
  enabled: boolean
  focused: boolean
  index: PromptTextIndex | null
  syntax: MarkdownSyntax | null
  blocks: MarkdownBlocks
  chunks: MarkdownChunk[]
  /** The draft's reference definitions; a change restyles links in blocks the edit did not touch. */
  definitions: string
  /** What an IME composition changed since the last redraw, as document positions. */
  dirty: { from: number; to: number } | null
  /** Off for drafts with more line styles than can be redrawn cheaply on each keystroke. */
  lineStyles: boolean
  styles: DecorationSet
}

/** `true` redraws everything, `'edited'` what changed since the last redraw (as after an IME
 *  composition); an object only reports focus. */
export type StylingMeta = true | 'edited' | { focused: boolean }

/** The meta a transaction carries for the styling plugin, if any it understands. */
export function readStylingMeta(meta: unknown): StylingMeta | undefined {
  if (meta === true || meta === 'edited') {
    return meta
  }
  return typeof meta === 'object' && meta !== null && 'focused' in meta
    ? { focused: meta.focused === true }
    : undefined
}

export const EMPTY_STYLING: Styling = {
  enabled: false,
  focused: false,
  index: null,
  syntax: null,
  blocks: new Map(),
  chunks: [],
  definitions: '',
  dirty: null,
  lineStyles: true,
  styles: DecorationSet.empty
}

export function applyStyling(
  tr: Transaction,
  previous: Styling,
  meta: StylingMeta | undefined,
  state: EditorState,
  enabled: boolean,
  highlights: ComposerCodeHighlights
): Styling {
  const focused = typeof meta === 'object' ? meta.focused : previous.focused
  if (!enabled) {
    highlights.keep(new Set())
    return { ...EMPTY_STYLING, focused }
  }
  // An IME composition keeps the layout it started with; what it changed is redrawn after it.
  if (tr.getMeta('composition') !== undefined) {
    return {
      ...previous,
      focused,
      dirty: union(mapRange(previous.dirty, tr), changedPositions(tr)),
      styles: previous.styles.map(tr.mapping, tr.doc)
    }
  }
  if (!tr.docChanged && meta !== true && meta !== 'edited' && previous.enabled) {
    return { ...previous, focused }
  }
  const index = promptTextIndex(state.doc)
  if (!index) {
    highlights.keep(new Set())
    return { ...EMPTY_STYLING, enabled, focused }
  }
  const { syntax, blocks, chunks, definitions } = readMarkdownSyntax(index.text, previous.blocks)
  const framed = syntax.code.filter((block) => framedCodeLines(index, block) !== null)
  highlights.keep(new Set(framed.map((block) => syntax.code.indexOf(block))))
  // Each line style is a node decoration, and ProseMirror checks every one against the document
  // on each keystroke; past the budget, only inline styling stays.
  const lineCount =
    syntax.lines.length +
    framed.reduce((sum, block) => sum + (framedCodeLines(index, block) ?? 0), 0)
  const lineStyles = lineCount * state.doc.childCount <= LINE_STYLE_BUDGET
  const draw = (range: { from: number; to: number }) =>
    chunkDecorations(index, syntax, highlights, range, lineStyles)
  let styles: DecorationSet
  if (
    meta === true ||
    !previous.index ||
    !previous.enabled ||
    previous.lineStyles !== lineStyles ||
    previous.definitions !== definitions
  ) {
    styles = DecorationSet.create(state.doc, draw({ from: 0, to: index.text.length }))
  } else {
    // Only the chunks an edit touched are redrawn; the rest move with the text. Steps that put
    // back equal text, and IME compositions, leave no text difference yet dropped what they covered.
    const touched = union(mapRange(previous.dirty, tr), changedPositions(tr))
    const range = changedChunks(
      previous.index.text,
      previous.chunks,
      index.text,
      chunks,
      touched
        ? { from: index.offset(touched.from), to: index.offset(touched.to) }
        : { from: index.text.length, to: 0 }
    )
    const mapped = previous.styles.map(tr.mapping, state.doc)
    styles = mapped
      .remove(mapped.find(index.position(range.from), index.position(range.to)))
      .add(state.doc, draw(range))
  }
  return {
    enabled,
    focused,
    index,
    syntax,
    blocks,
    chunks,
    definitions,
    dirty: null,
    lineStyles,
    styles
  }
}

// Lines styled times lines in the draft: ProseMirror's check per keystroke stays near a millisecond.
const LINE_STYLE_BUDGET = 200_000

type Positions = { from: number; to: number } | null

/** Where a transaction's steps put their content, in the document it produced. */
function changedPositions(tr: Transaction): Positions {
  let range: Positions = null
  tr.mapping.maps.forEach((map, step) => {
    const rest = tr.mapping.slice(step + 1)
    map.forEach((_oldFrom, _oldTo, from, to) => {
      range = union(range, { from: rest.map(from, -1), to: rest.map(to, 1) })
    })
  })
  return range
}

function mapRange(range: Positions, tr: Transaction): Positions {
  return range && { from: tr.mapping.map(range.from, -1), to: tr.mapping.map(range.to, 1) }
}

function union(a: Positions, b: Positions): Positions {
  return a && b ? { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) } : (a ?? b)
}

/** The text range, in whole chunks, that differs between two versions of the draft. A change that
 *  reshapes the chunks after it, like opening a fence, extends it to the end. */
export function changedChunks(
  before: string,
  beforeChunks: readonly MarkdownChunk[],
  after: string,
  afterChunks: readonly MarkdownChunk[],
  replaced: { from: number; to: number } = { from: after.length, to: 0 }
): { from: number; to: number } {
  const shortest = Math.min(before.length, after.length)
  let prefix = 0
  while (prefix < shortest && before[prefix] === after[prefix]) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++
  }
  const changeStart = Math.min(prefix, replaced.from)
  const changeEnd = Math.max(after.length - suffix, replaced.to)
  const shift = after.length - before.length
  // Old chunks in the new text's offsets; what lay inside the change lands on its edges.
  const place = (offset: number, edge: number): number =>
    offset < changeStart ? offset : offset >= changeEnd - shift ? offset + shift : edge
  const old = beforeChunks.map((chunk) => ({
    ...chunk,
    from: place(chunk.from, changeStart),
    to: place(chunk.to, changeEnd)
  }))
  const range = { from: changeStart, to: changeEnd }
  // Chunks next to the change count, then any chunk the range reaches into pulls it to its end.
  for (const chunk of [...old, ...afterChunks]) {
    if (chunk.to >= changeStart - 1 && chunk.from <= changeEnd + 1) {
      range.from = Math.min(range.from, chunk.from)
      range.to = Math.max(range.to, chunk.to)
    }
  }
  for (let grown = true; grown;) {
    grown = false
    for (const chunk of [...old, ...afterChunks]) {
      if (chunk.to > range.from && chunk.from < range.to) {
        if (chunk.from < range.from || chunk.to > range.to) {
          range.from = Math.min(range.from, chunk.from)
          range.to = Math.max(range.to, chunk.to)
          grown = true
        }
      }
    }
  }
  // After the range, old and new chunks must line up one for one, or the change reshaped them.
  const oldTail = old.filter((chunk) => chunk.from > range.to)
  const newTail = afterChunks.filter((chunk) => chunk.from > range.to)
  const same =
    oldTail.length === newTail.length &&
    oldTail.every(
      (chunk, index) =>
        chunk.kind === newTail[index].kind &&
        (chunk.context ?? 0) === (newTail[index].context ?? 0) &&
        (chunk.fenceColumn ?? 0) === (newTail[index].fenceColumn ?? 0) &&
        chunk.from === newTail[index].from &&
        chunk.to === newTail[index].to
    )
  return same ? range : { from: range.from, to: after.length }
}
