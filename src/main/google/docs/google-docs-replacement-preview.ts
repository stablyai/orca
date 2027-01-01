import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { quoteAcrossBreaks } from './google-docs-text'

const MAX_CODE_UNITS = 2_000_000
const YIELD_AFTER_MS = 8
const CLOCK_CHECK_UNITS = 16_384
const STEP_UNITS = 64
const JOIN_AFTER_PARTS = 8_192
// The only letter whose lowercase form is longer (two code units).
const DOTTED_I = '\u0130'

type PreviewText = { original: string; folded: string; inCell: boolean }
type FoundText = { foldedNeedle: string; text: PreviewText; starts: number[] }

/** Offsets must be asked for in ascending order; undefined means inside a lowercase expansion. */
function sourceOffsets({ original, folded }: PreviewText): (at: number) => number | undefined {
  let expanded = 0
  let next = folded.length === original.length ? -1 : original.indexOf(DOTTED_I)
  return (at) => {
    while (next !== -1 && next + expanded + 1 < at) {
      expanded++
      next = original.indexOf(DOTTED_I, next + 1)
    }
    return next !== -1 && next + expanded + 1 === at ? undefined : at - expanded
  }
}

/** The doc's text as each replacement would leave it. Only changed paragraphs are folded again. */
export async function createDocReplacementPreview(
  originals: readonly { text: string; inCell: boolean }[],
  matchCase: boolean
) {
  // The caller just read the whole doc, so a large one yields at the first clock check.
  let sliceStart = 0
  let units = 0
  const yieldDue = (work: number) => {
    units += work
    if (units < CLOCK_CHECK_UNITS) {
      return false
    }
    units = 0
    return performance.now() - sliceStart >= YIELD_AFTER_MS
  }
  const pause = async () => {
    await yieldToEventLoop()
    sliceStart = performance.now()
  }
  const fold = (value: string) => (matchCase ? value : value.toLowerCase())

  const texts: PreviewText[] = []
  let size = 0
  for (const { text: original, inCell } of originals) {
    if (yieldDue(original.length + STEP_UNITS)) {
      await pause()
    }
    texts.push({ original, folded: fold(original), inCell })
    size += original.length
  }
  // An already larger document may still shrink.
  const maxCodeUnits = Math.max(MAX_CODE_UNITS, size)

  return {
    async find(needle: string, literals: readonly FoundText[] = []) {
      const foldedNeedle = fold(needle)
      const found: FoundText[] = []
      let literalIndex = 0
      let count = 0
      let cellCount = 0
      for (const text of foldedNeedle ? texts : []) {
        if (yieldDue(text.folded.length + STEP_UNITS)) {
          await pause()
        }
        const literal = literals[literalIndex]?.text === text ? literals[literalIndex++] : undefined
        let range = 0
        const starts: number[] = []
        let at = text.folded.indexOf(foldedNeedle)
        while (at !== -1) {
          const end = at + foldedNeedle.length
          if (literal) {
            while (
              range < literal.starts.length &&
              literal.starts[range] + literal.foldedNeedle.length < end
            ) {
              range++
            }
          }
          if (!literal || range === literal.starts.length || literal.starts[range] > at) {
            starts.push(at)
          }
          if (yieldDue(STEP_UNITS)) {
            await pause()
          }
          at = text.folded.indexOf(foldedNeedle, end)
        }
        if (starts.length > 0) {
          found.push({ foldedNeedle, text, starts })
          count += starts.length
          if (text.inCell) {
            cellCount += starts.length
          }
        }
      }
      return { needle, count, cellCount, found }
    },

    /** Whether `docs read` shows `needle` somewhere one of its `<br>` is a cell's line break. */
    async spansBreak(needle: string): Promise<boolean> {
      const acrossBreaks = quoteAcrossBreaks(fold(needle))
      for (const text of acrossBreaks ? texts : []) {
        if (yieldDue(text.folded.length + STEP_UNITS)) {
          await pause()
        }
        if (text.inCell && acrossBreaks && text.folded.search(acrossBreaks) !== -1) {
          return true
        }
      }
      return false
    },

    /** False when the text would grow too large; the preview is unusable after that. */
    async replace(found: readonly FoundText[], replacement: string): Promise<boolean> {
      for (const { foldedNeedle, text, starts } of found) {
        const { original } = text
        const sourceOffset = sourceOffsets(text)
        const chunks: string[] = []
        let parts: string[] = []
        let from = 0
        for (const at of starts) {
          if (yieldDue(STEP_UNITS)) {
            await pause()
          }
          const start = sourceOffset(at)
          const end = sourceOffset(at + foldedNeedle.length)
          // How Google matches part of such a letter is unknown, so the letter stays as it is.
          if (start === undefined || end === undefined) {
            continue
          }
          size += replacement.length - (end - start)
          if (size > maxCodeUnits) {
            return false
          }
          parts.push(original.slice(from, start), replacement)
          from = end
          if (parts.length >= JOIN_AFTER_PARTS) {
            chunks.push(parts.join(''))
            parts = []
          }
        }
        chunks.push(...parts, original.slice(from))
        // Keep original casing: changing a prefix can change a later sigma match.
        text.original = chunks.join('')
        if (yieldDue(text.original.length)) {
          await pause()
        }
        text.folded = fold(text.original)
      }
      return true
    }
  }
}
