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
import { chunkDecorations } from './native-chat-composer-markdown-decorations'

export type Styling = {
  enabled: boolean
  focused: boolean
  index: PromptTextIndex | null
  syntax: MarkdownSyntax | null
  blocks: MarkdownBlocks
  chunks: MarkdownChunk[]
  styles: DecorationSet
}

/** `true` redraws everything; an object only reports focus. */
export type StylingMeta = true | { focused: boolean }

export const EMPTY_STYLING: Styling = {
  enabled: false,
  focused: false,
  index: null,
  syntax: null,
  blocks: new Map(),
  chunks: [],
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
  // An IME composition keeps the layout it started with; it is redrawn when it ends.
  if (tr.getMeta('composition') !== undefined) {
    return { ...previous, focused, styles: previous.styles.map(tr.mapping, tr.doc) }
  }
  if (!tr.docChanged && meta !== true && previous.enabled) {
    return { ...previous, focused }
  }
  const index = promptTextIndex(state.doc)
  if (!index) {
    return { ...EMPTY_STYLING, enabled, focused }
  }
  const { syntax, blocks, chunks } = readMarkdownSyntax(index.text, previous.blocks)
  let styles: DecorationSet
  if (meta === true || !previous.index || !tr.docChanged) {
    highlights.keep(new Set(syntax.code.map((_, ordinal) => ordinal)))
    styles = DecorationSet.create(
      state.doc,
      chunkDecorations(index, syntax, highlights, { from: 0, to: index.text.length })
    )
  } else {
    // Only the chunks a keystroke touched are redrawn; the rest move with the text.
    const range = changedChunks(previous.index.text, previous.chunks, index.text, chunks)
    const mapped = previous.styles.map(tr.mapping, state.doc)
    styles = mapped
      .remove(mapped.find(index.position(range.from), index.position(range.to)))
      .add(state.doc, chunkDecorations(index, syntax, highlights, range))
  }
  return { enabled, focused, index, syntax, blocks, chunks, styles }
}

/** The text range, in whole chunks, that differs between two versions of the draft. A change that
 *  reshapes the chunks after it, like opening a fence, extends it to the end. */
export function changedChunks(
  before: string,
  beforeChunks: readonly MarkdownChunk[],
  after: string,
  afterChunks: readonly MarkdownChunk[]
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
  const changeEnd = after.length - suffix
  let from = prefix
  let to = changeEnd
  for (const chunk of afterChunks) {
    if (chunk.to >= prefix - 1 && chunk.from <= changeEnd + 1) {
      from = Math.min(from, chunk.from)
      to = Math.max(to, chunk.to)
    }
  }
  const shift = after.length - before.length
  let older = beforeChunks.length - 1
  for (let newer = afterChunks.length - 1; newer >= 0 && afterChunks[newer].from > to; newer--) {
    const chunk = afterChunks[newer]
    const old = beforeChunks[older--]
    if (
      !old ||
      old.kind !== chunk.kind ||
      old.from + shift !== chunk.from ||
      old.to + shift !== chunk.to
    ) {
      return { from, to: after.length }
    }
  }
  return { from, to }
}
