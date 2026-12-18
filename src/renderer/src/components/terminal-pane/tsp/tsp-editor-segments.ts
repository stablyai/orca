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

export function buildTspEditorSegments(input: {
  text: string
  cursor: number | undefined
  anchor: number | null | undefined
  decor: readonly TspEditorDecor[]
  showCaret: boolean
}): TspEditorSegment[] {
  const { text } = input
  const cursor = snapTspTextOffset(text, input.cursor ?? text.length)
  const anchor =
    typeof input.anchor === 'number' ? snapTspTextOffset(text, input.anchor) : undefined
  const selFrom = anchor === undefined ? cursor : Math.min(anchor, cursor)
  const selTo = anchor === undefined ? cursor : Math.max(anchor, cursor)
  const decor = input.decor
    .map((entry) => ({
      ...entry,
      from: snapTspTextOffset(text, entry.from),
      to: snapTspTextOffset(text, entry.to)
    }))
    .filter((entry) => entry.to > entry.from)

  const cuts = new Set<number>([0, text.length, selFrom, selTo, cursor])
  for (const entry of decor) {
    cuts.add(entry.from)
    cuts.add(entry.to)
  }
  const points = [...cuts].sort((a, b) => a - b)
  const segments: TspEditorSegment[] = []
  for (let index = 0; index < points.length; index++) {
    const from = points[index]
    if (input.showCaret && from === cursor) {
      segments.push({ type: 'caret' })
    }
    const to = points[index + 1]
    if (to === undefined || to === from) {
      continue
    }
    const covering = decor.filter((entry) => entry.from <= from && entry.to >= to)
    segments.push({
      type: 'text',
      text: text.slice(from, to),
      tokens: covering.map((entry) => entry.s).join(' '),
      fx: covering.find((entry) => entry.fx)?.fx,
      selected: from >= selFrom && to <= selTo && selTo > selFrom
    })
  }
  return segments
}
