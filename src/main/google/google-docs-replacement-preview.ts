import { GoogleToolError } from './google-api-client'

function lowercaseBoundaries(original: string, folded: string): Int32Array {
  const boundaries = new Int32Array(folded.length + 1).fill(-1)
  let sourceOffset = 0
  let foldedOffset = 0
  for (const character of original) {
    boundaries[foldedOffset] = sourceOffset
    sourceOffset += character.length
    // Default contextual lowercasing changes sigma's shape, but not its length.
    foldedOffset += character.toLowerCase().length
  }
  boundaries[foldedOffset] = sourceOffset
  return boundaries
}

/** Keep original casing between requests: changing a prefix can change a later sigma match. */
export function prepareDocTextReplacement(
  texts: readonly string[],
  old: string,
  replacement: string,
  matchCase: boolean
): { count: number; preview: (maxCodeUnits: number) => string[] } {
  const wanted = matchCase ? old : old.toLowerCase()
  let count = 0
  const segments = texts.map((original) => {
    const folded = matchCase ? original : original.toLowerCase()
    const starts: number[] = []
    if (wanted.length > 0) {
      for (
        let at = folded.indexOf(wanted);
        at !== -1;
        at = folded.indexOf(wanted, at + wanted.length)
      ) {
        starts.push(at)
      }
    }
    count += starts.length
    return { original, folded, starts }
  })

  return {
    count,
    preview(maxCodeUnits) {
      let size = texts.reduce((total, text) => total + text.length, 0)
      const plans = segments.map(({ original, folded, starts }) => {
        const boundaries =
          starts.length > 0 && folded.length !== original.length
            ? lowercaseBoundaries(original, folded)
            : undefined
        const ranges = starts.map((at): [number, number] => {
          const start = boundaries ? boundaries[at] : at
          const end = boundaries ? boundaries[at + wanted.length] : at + wanted.length
          if (start === undefined || end === undefined || start < 0 || end < 0) {
            throw new GoogleToolError(
              'Nothing changed. A case-insensitive match splits a lowercase character expansion, so later replacements cannot be checked safely. Use --match-case or split the batch.'
            )
          }
          size += replacement.length - (end - start)
          return [start, end]
        })
        return { original, ranges }
      })
      if (size > maxCodeUnits) {
        throw new GoogleToolError(
          'Nothing changed. This replacement batch exceeds the local preview budget. Use a smaller batch.'
        )
      }
      return plans.map(({ original, ranges }) => {
        if (ranges.length === 0) {
          return original
        }
        const parts: string[] = []
        let from = 0
        for (const [start, end] of ranges) {
          parts.push(original.slice(from, start), replacement)
          from = end
        }
        parts.push(original.slice(from))
        return parts.join('')
      })
    }
  }
}
