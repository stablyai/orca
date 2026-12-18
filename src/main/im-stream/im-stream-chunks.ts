import {
  clampUtf8TextPrefix,
  getUtf8ByteLength,
  getUtf8ChunkEndIndex,
  isUtf8ByteLengthWithinLimit
} from '../../shared/text/utf8-byte-limits'

/** Words around one part of an answer split across messages; part and total count from 1. */
export type ImPartLabel = (part: number, total: number) => { before: string; after: string }

export const IM_PART_LABEL: ImPartLabel = (part, total) => ({
  before: part > 1 ? `(${part}/${total})\n` : '',
  after: part < total ? `\n\n(${part}/${total}, continued)` : ''
})

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const INFO_MAX_BYTES = 64
const MIN_BUDGET = 256

type Fence = { ch: string; len: number; info: string }

/** The fence a part leaves open, if any. Closing fences must use the opener's character and be
 *  at least as long as its marker; a piece that starts mid-line can't open or close a fence. */
function openFenceAfter(
  text: string,
  open: Fence | null,
  startsAtLineStart: boolean
): Fence | null {
  let fence = open
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (index === 0 && !startsAtLineStart) {
      continue
    }
    const match = FENCE.exec(lines[index] ?? '')
    if (!match) {
      continue
    }
    const marker = match[2] ?? ''
    const info = match[3] ?? ''
    if (fence === null) {
      fence = { ch: marker[0] ?? '`', len: marker.length, info }
    } else if (marker[0] === fence.ch && marker.length >= fence.len && info.trim() === '') {
      fence = null
    }
  }
  return fence
}

function markerOf(fence: Fence): string {
  return fence.ch.repeat(fence.len)
}

function reopenedFence(fence: Fence): string {
  return `${markerOf(fence)}${clampUtf8TextPrefix(fence.info, INFO_MAX_BYTES)}\n`
}

function cutAt(text: string, budget: number): number {
  const end = getUtf8ChunkEndIndex(text, 0, budget)
  if (end >= text.length) {
    return text.length
  }
  const floor = Math.floor(end / 2)
  for (const boundary of ['\n\n', '\n', '。', '. ', ' ']) {
    const at = text.lastIndexOf(boundary, end - boundary.length)
    if (at > floor) {
      return at + boundary.length
    }
  }
  return end
}

function splitOnce(text: string, maxBytes: number, label: ImPartLabel): string[] {
  const sample = label(999_999, 999_999)
  const labelReserve = getUtf8ByteLength(sample.before + sample.after)
  const bodies: string[] = []
  let rest = text
  let fence: Fence | null = null
  let startsAtLineStart = true
  while (rest.length > 0) {
    const repairReserve = fence ? getUtf8ByteLength(reopenedFence(fence)) + fence.len + 1 : 0
    const budget = maxBytes - labelReserve - repairReserve
    if (budget < MIN_BUDGET) {
      throw new Error('IM message limit too small to split into')
    }
    const end = cutAt(rest, budget)
    const piece = rest.slice(0, end)
    rest = rest.slice(end)
    const after = openFenceAfter(piece, fence, startsAtLineStart)
    const closing = after === null ? '' : `\n${markerOf(after)}`
    bodies.push(
      `${fence === null ? '' : reopenedFence(fence)}${piece}${rest.length > 0 ? closing : ''}`
    )
    startsAtLineStart = piece.endsWith('\n')
    fence = after
  }
  return bodies.map((body, index) => {
    const { before, after } = label(index + 1, bodies.length)
    return `${before}${body}${after}`
  })
}

/** Splits text into parts each within maxBytes (UTF-8), labelled, never dropping any of it. A code
 *  block cut between parts is closed at the cut and reopened in the next part. */
export function splitImText(text: string, maxBytes: number, label = IM_PART_LABEL): string[] {
  if (isUtf8ByteLengthWithinLimit(text, maxBytes)) {
    return [text]
  }
  let limit = maxBytes
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let parts: string[]
    try {
      parts = splitOnce(text, limit, label)
    } catch (error) {
      if (limit >= maxBytes) {
        throw error
      }
      limit = Math.floor(limit * 0.85)
      continue
    }
    const longest = parts.reduce((max, part) => Math.max(max, getUtf8ByteLength(part)), 0)
    if (longest <= maxBytes) {
      return parts
    }
    const excess = longest - maxBytes
    limit = Math.max(MIN_BUDGET, Math.min(limit - excess - 1, Math.floor(limit * 0.85)))
  }
  throw new Error('IM message limit too small to split into')
}
