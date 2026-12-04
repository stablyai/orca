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
    // Steps that replaced text with equal text leave no difference, yet dropped what they covered.
    let stepFrom = index.text.length
    let stepTo = 0
    tr.mapping.maps.forEach((map, step) => {
      const rest = tr.mapping.slice(step + 1)
      map.forEach((_oldFrom, _oldTo, from, to) => {
        stepFrom = Math.min(stepFrom, index.offset(rest.map(from, -1)))
        stepTo = Math.max(stepTo, index.offset(rest.map(to, 1)))
      })
    })
    const range = changedChunks(previous.index.text, previous.chunks, index.text, chunks, {
      from: stepFrom,
      to: stepTo
    })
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
  let from = changeStart
  let to = changeEnd
  for (const chunk of afterChunks) {
    if (chunk.to >= changeStart - 1 && chunk.from <= changeEnd + 1) {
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
