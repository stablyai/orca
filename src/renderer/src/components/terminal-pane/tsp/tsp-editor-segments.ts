// Splits an `editor`'s text into styled runs around its decorations, selection and caret (UTF-16 offsets).
import { isTspRecord, type TspSpan } from '../../../../../shared/tsp/tsp-prop-readers'

export type TspEditorDecor = {
  readonly from: number
  readonly to: number
  readonly s: string
  readonly fx?: TspSpan['fx']
}

export type TspEditorSegment =
  | {
      readonly type: 'text'
      readonly text: string
      readonly tokens: string
      readonly fx?: TspSpan['fx']
      readonly selected: boolean
    }
  | { readonly type: 'caret' }

/** Clamps `offset` into `text`, moving it to the start of a surrogate pair it would split. */
export function snapTspTextOffset(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, Math.trunc(offset)))
  const here = text.charCodeAt(clamped)
  const before = text.charCodeAt(clamped - 1)
  // Low surrogate after a high one: the offset sits inside one code point.
  if (here >= 0xdc00 && here <= 0xdfff && before >= 0xd800 && before <= 0xdbff) {
    return clamped - 1
  }
  return clamped
}

export function readTspEditorDecor(value: unknown): readonly TspEditorDecor[] {
  if (!Array.isArray(value)) {
    return []
  }
  const decor: TspEditorDecor[] = []
  for (const entry of value) {
    if (
      isTspRecord(entry) &&
      typeof entry.from === 'number' &&
      typeof entry.to === 'number' &&
      typeof entry.s === 'string'
    ) {
      const fx = entry.fx === 'shimmer' || entry.fx === 'pulse' ? entry.fx : undefined
      decor.push({ from: entry.from, to: entry.to, s: entry.s, fx })
    }
  }
  return decor
}

/** One stretch of text under the same decorations; runs tile the whole text in order. */
export type TspEditorRun = {
  readonly from: number
  readonly to: number
  readonly tokens: string
  readonly fx?: TspSpan['fx']
}

/** Decoration coverage of `text`, independent of caret and selection so cursor moves reuse it. */
export function buildTspEditorRuns(text: string, input: readonly TspEditorDecor[]): TspEditorRun[] {
  const decor = input
    .map((entry) => ({
      ...entry,
      from: snapTspTextOffset(text, entry.from),
      to: snapTspTextOffset(text, entry.to)
    }))
    .filter((entry) => entry.to > entry.from)
  const cuts = new Set<number>([0, text.length])
  for (const entry of decor) {
    cuts.add(entry.from)
    cuts.add(entry.to)
  }
  const points = [...cuts].sort((a, b) => a - b)
  // Every decoration edge is a cut, so a decoration covers a run iff it is open at the run's start.
  const byStart = decor.map((_, index) => index).sort((a, b) => decor[a].from - decor[b].from)
  const byEnd = decor.map((_, index) => index).sort((a, b) => decor[a].to - decor[b].to)
  const open = new Set<number>()
  let nextStart = 0
  let nextEnd = 0
  let covering: { tokens: string; fx?: TspSpan['fx'] } = { tokens: '' }
  const runs: TspEditorRun[] = []
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index]
    let changed = false
    for (; nextEnd < byEnd.length && decor[byEnd[nextEnd]].to <= from; nextEnd++) {
      changed = open.delete(byEnd[nextEnd]) || changed
    }
    for (; nextStart < byStart.length && decor[byStart[nextStart]].from <= from; nextStart++) {
      open.add(byStart[nextStart])
      changed = true
    }
    if (changed) {
      // Overlapping styles apply in the order the program listed them.
      const ordered = [...open].sort((a, b) => a - b).map((at) => decor[at])
      covering = {
        tokens: ordered.map((entry) => entry.s).join(' '),
        fx: ordered.find((entry) => entry.fx)?.fx
      }
    }
    runs.push({ from, to: points[index + 1], ...covering })
  }
  return runs
}

/** Splits `runs` at the selection edges and the caret: linear in the runs, no decoration work. */
export function buildTspEditorSegments(input: {
  text: string
  runs: readonly TspEditorRun[]
  cursor: number | undefined
  anchor: number | null | undefined
  showCaret: boolean
}): TspEditorSegment[] {
  const { text } = input
  const cursor = snapTspTextOffset(text, input.cursor ?? text.length)
  const anchor =
    typeof input.anchor === 'number' ? snapTspTextOffset(text, input.anchor) : undefined
  const selFrom = anchor === undefined ? cursor : Math.min(anchor, cursor)
  const selTo = anchor === undefined ? cursor : Math.max(anchor, cursor)
  const marks = [...new Set([selFrom, selTo, cursor])].sort((a, b) => a - b)
  const segments: TspEditorSegment[] = []
  const caretAt = (at: number): void => {
    if (input.showCaret && at === cursor) {
      segments.push({ type: 'caret' })
    }
  }
  let mark = 0
  for (const run of input.runs) {
    let from = run.from
    while (from < run.to) {
      while (mark < marks.length && marks[mark] < from) {
        mark++
      }
      if (mark < marks.length && marks[mark] === from) {
        caretAt(from)
        mark++
      }
      const to = mark < marks.length && marks[mark] < run.to ? marks[mark] : run.to
      segments.push({
        type: 'text',
        text: text.slice(from, to),
        tokens: run.tokens,
        fx: run.fx,
        selected: from >= selFrom && to <= selTo && selTo > selFrom
      })
      from = to
    }
  }
  // A caret at the end of the text (or in an empty one) follows every run.
  if (cursor === text.length) {
    caretAt(cursor)
  }
  return segments
}
