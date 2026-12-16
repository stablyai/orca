export type MarkdownReadingPosition = {
  signature: string
  previous: string | undefined
  next: string | undefined
  occurrence: number
  copies: number
}

export function recordMarkdownReadingPosition<T>(
  rows: readonly T[],
  index: number,
  signatureOf: (row: T) => string | undefined
): MarkdownReadingPosition | null {
  if (index < 0 || index >= rows.length) {
    return null
  }
  const signature = signatureOf(rows[index])
  if (!signature) {
    return null
  }
  let occurrence = 0
  let copies = 0
  for (let i = 0; i < rows.length; i++) {
    if (signatureOf(rows[i]) === signature) {
      copies++
      if (i < index) {
        occurrence++
      }
    }
  }
  return {
    signature,
    previous: index > 0 ? signatureOf(rows[index - 1]) : undefined,
    next: index + 1 < rows.length ? signatureOf(rows[index + 1]) : undefined,
    occurrence,
    copies
  }
}

export function findMarkdownReadingPosition<T>(
  rows: readonly T[],
  position: MarkdownReadingPosition,
  signatureOf: (row: T) => string | undefined
): number | null {
  let occurrence = 0
  let sameOccurrence: number | null = null
  let sameContext: number | null = null
  let ambiguous = false
  for (let i = 0; i < rows.length; i++) {
    if (signatureOf(rows[i]) !== position.signature) {
      continue
    }
    if (occurrence === position.occurrence) {
      sameOccurrence = i
    }
    occurrence++
    if (
      (i > 0 ? signatureOf(rows[i - 1]) : undefined) === position.previous &&
      (i + 1 < rows.length ? signatureOf(rows[i + 1]) : undefined) === position.next
    ) {
      ambiguous = sameContext !== null
      sameContext = i
    }
  }
  if (occurrence === position.copies) {
    return sameOccurrence
  }
  // An added or removed copy makes the ordinal unreliable. Only follow unique neighbors.
  return ambiguous ? null : sameContext
}
