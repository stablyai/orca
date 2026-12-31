import * as delim from './html-emphasis-delimiter'
import { LINE_BREAK_TAG, type InlineLineBreaks } from './html-inline-elements'

// Local numeric constants allow esbuild to constant-fold offsets in the mobile web eager bundle.
const PART_PLAIN = 0
const PART_OTHER = 1
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_BREAK = 4
const PART_CODE = 5
const M_STRONG = 1
const M_PRESERVED = 2
const M_BLOCKED = 4

export type MarkKind = 'strong' | 'em' | 'strike'

/** Where the output stands. A mark sets it aside whole, so one that turns out empty leaves no trace. */
type OutputPosition = {
  /** Whitespace not written yet, which has to stay outside the delimiters of a mark. */
  space: string
  hasContent: boolean
  afterBlock: boolean
  afterBreak: boolean
  /** The first and last parts since the open mark's delimiter that are content; -1 for none. */
  first: number
  last: number
  /** Parts already searched for trailing backslashes, and whether those end in an odd number. */
  scanned: number
  oddBackslash: boolean
}

type OpenMark = {
  kind: MarkKind
  /** The `_` or `__` the source used, which is kept; null for any other mark. */
  underscores: string | null
  /** The part for what goes before the delimiter; the delimiter is the next one. */
  gapIdx: number
  before: OutputPosition
  afterOddBackslash: boolean
}

const gapKind = (gap: string): number =>
  gap.includes('\n') || gap.includes(LINE_BREAK_TAG) ? PART_BREAK : PART_PLAIN

/** The Markdown of one run of inline nodes, as parts whose delimiters can still change. */
export class InlineOutput {
  readonly parts: string[] = []
  readonly kinds: number[] = []
  marks: number[] | null = null
  hasUnderscoreMark = false
  hasPlainBacktick = false
  hasBoundary = false
  private readonly breaks: InlineLineBreaks
  private at: OutputPosition = {
    space: '',
    hasContent: false,
    afterBlock: false,
    afterBreak: false,
    first: -1,
    last: -1,
    scanned: 0,
    oddBackslash: false
  }

  constructor(breaks: InlineLineBreaks) {
    this.breaks = breaks
  }

  addSpace(space: string): void {
    this.at.space += space
  }

  hasSpace(): boolean {
    return this.at.space !== ''
  }

  /** What comes next starts on its own line, as after a paragraph in a list item. */
  endBlock(): void {
    this.at.afterBlock = true
  }

  /** Whether what comes next touches the last part, with no space or line break between them. */
  touchesLast(): boolean {
    return !this.at.space && !this.needsLineBreak()
  }

  hasOddBackslash = (): boolean => {
    const { at, parts } = this
    if (parts.length !== at.scanned) {
      at.oddBackslash = delim.oddTrailBs(parts, at.scanned, at.oddBackslash)
      at.scanned = parts.length
    }
    return at.oddBackslash
  }

  /** The part at `index` was rewritten, so its trailing backslashes must be counted again. */
  rescanFrom(index: number): void {
    this.at.scanned = Math.min(this.at.scanned, index)
  }

  write(md: string, kind: number): void {
    if (this.needsLineBreak()) {
      this.push(LINE_BREAK_TAG, PART_BREAK)
    } else if (!this.at.afterBlock) {
      this.push(this.at.space, PART_PLAIN)
    }
    this.writeContent(md, kind)
  }

  writeBlock(md: string, endsBreak: boolean): void {
    if (this.at.hasContent && !this.at.afterBreak) {
      this.push(LINE_BREAK_TAG, PART_BREAK)
    }
    this.writeContent(md, PART_OTHER)
    this.at.afterBlock = true
    this.at.afterBreak = endsBreak
  }

  writeBreak(isTag: boolean): void {
    this.write(isTag ? LINE_BREAK_TAG : '\n', PART_BREAK)
    this.at.afterBreak = isTag
  }

  openMark(kind: MarkKind, underscores: string | null): OpenMark {
    const before = this.at
    const afterOddBackslash = kind !== 'strike' && this.touchesLast() && this.hasOddBackslash()
    const gapIdx = this.parts.length
    this.parts.push('', underscores ?? '')
    this.kinds.push(PART_PLAIN, PART_OPEN_DELIM)
    this.at = { ...before, space: '', afterBlock: false, first: -1, last: -1 }
    return { kind, underscores, gapIdx, before, afterOddBackslash }
  }

  /** `hasUnderscore`: the mark's text holds a `_` that could close it. */
  closeMark(mark: OpenMark, el: Element, hasUnderscore: boolean): void {
    const { parts, kinds } = this
    const { kind, underscores, gapIdx, before } = mark
    const openIdx = gapIdx + 1
    this.push(this.at.space, PART_PLAIN)
    const { first, last } = this.at
    const [lead, trail, firstBody, lastBody] = delim.trimEdges(
      parts,
      openIdx + 1,
      parts.length,
      this.breaks === 'newline' ? null : LINE_BREAK_TAG
    )
    this.at = before
    const isEmpty = firstBody === -1
    if (isEmpty && !lead) {
      parts.length = kinds.length = gapIdx
      return
    }
    const gap = (this.needsLineBreak() ? LINE_BREAK_TAG : before.space) + lead
    parts[gapIdx] = gap
    kinds[gapIdx] = gapKind(gap)
    if (isEmpty) {
      // Only whitespace: it is kept, without delimiters around it.
      parts.length = kinds.length = openIdx
      this.moveTo(gapIdx, gapIdx, el)
      return
    }
    if (mark.afterOddBackslash && !lead) {
      parts[gapIdx] = '\\'
      kinds[gapIdx] = PART_OPEN_DELIM
    }
    if (kind !== 'strike') {
      delim.escapeTrailBs(parts, firstBody, lastBody)
    }
    const delimiter = kind === 'strike' ? '~~' : (underscores ?? (kind === 'strong' ? '**' : '*'))
    parts[openIdx] = delimiter
    const closeIdx = parts.length
    parts.push(delimiter)
    kinds.push(PART_CLOSE_DELIM)
    if (trail) {
      parts.push(trail)
      kinds.push(gapKind(trail))
    }
    const firstIdx = first !== -1 && parts[first] ? first : firstBody
    const lastIdx = last !== -1 && parts[last] ? last : lastBody
    this.hasUnderscoreMark ||= underscores !== null
    ;(this.marks ??= []).push(
      openIdx,
      closeIdx,
      (kind === 'strong' ? M_STRONG : 0) |
        (underscores ? M_PRESERVED : 0) |
        (underscores && hasUnderscore ? M_BLOCKED : 0),
      firstIdx,
      lastIdx
    )
    this.moveTo(firstIdx, trail ? parts.length - 1 : lastIdx, el)
  }

  /** Writes the space still held back. Nothing may follow. */
  finish(): void {
    if (!this.at.afterBlock) {
      this.push(this.at.space, PART_PLAIN)
    }
  }

  private needsLineBreak(): boolean {
    const { afterBlock, hasContent, afterBreak } = this.at
    return afterBlock && hasContent && !afterBreak
  }

  private writeContent(md: string, kind: number): void {
    this.hasPlainBacktick ||= kind === PART_PLAIN && md.includes('`')
    this.hasBoundary ||= kind === PART_CODE || kind === PART_OTHER
    this.push(md, kind)
    const { at } = this
    at.space = ''
    at.hasContent = true
    at.afterBlock = false
    at.afterBreak = false
  }

  private push(chunk: string, kind: number): void {
    if (!chunk) {
      return
    }
    const { at, parts } = this
    at.last = parts.length
    at.first = at.first === -1 ? at.last : at.first
    parts.push(chunk)
    this.kinds.push(kind)
  }

  /** Continues after a mark whose content runs from `first` to `last`. */
  private moveTo(first: number, last: number, el: Element): void {
    const { at } = this
    at.space = ''
    at.hasContent = true
    at.afterBlock = false
    at.afterBreak = this.breaks === 'item' && delim.endsBreak(el)
    at.first = at.first === -1 ? first : at.first
    at.last = last
  }
}
