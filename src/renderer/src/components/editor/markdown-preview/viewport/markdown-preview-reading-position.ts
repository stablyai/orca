// Keep the tab marker bounded even in a document made entirely of repeated blocks.
const PASSAGE_RADIUS = 16

type ReadingPassage = {
  signatures: string[]
  offset: number
  index: number
  blockCount: number
  twoBefore: string | undefined
  twoAfter: string | undefined
}

export type MarkdownReadingPosition = {
  signature: string
  previous: string | undefined
  next: string | undefined
  occurrence: number
  copies: number
  passage: ReadingPassage | null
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
    copies,
    passage: copies > 1 ? recordPassage(rows, index, signatureOf) : null
  }
}

export function findMarkdownReadingPosition<T>(
  rows: readonly T[],
  position: MarkdownReadingPosition,
  signatureOf: (row: T) => string | undefined
): number | null {
  // Moving one copy past another changes the reader’s ordinal without changing the count.
  if (position.passage) {
    const index = findPassage(rows, position.passage, signatureOf)
    if (index !== null) {
      return index
    }
  }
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

function uniqueIndices<T>(
  rows: readonly T[],
  candidates: readonly (string | undefined)[],
  signatureOf: (row: T) => string | undefined
): Map<string, number> {
  const indices = new Map<string, number>()
  for (const key of candidates) {
    if (key) {
      indices.set(key, -1)
    }
  }
  for (let i = 0; i < rows.length && indices.size > 0; i++) {
    const key = signatureOf(rows[i])
    if (!key) {
      continue
    }
    const previous = indices.get(key)
    if (previous === -1) {
      indices.set(key, i)
    } else if (previous !== undefined) {
      indices.delete(key)
    }
  }
  return indices
}

function recordPassage<T>(
  rows: readonly T[],
  index: number,
  signatureOf: (row: T) => string | undefined
): ReadingPassage | null {
  const first = Math.max(index - PASSAGE_RADIUS, 0)
  const keys = rows.slice(first, index + PASSAGE_RADIUS + 1).map(signatureOf)
  const unique = uniqueIndices(rows, keys, signatureOf)
  const center = index - first
  const start = keys.findLastIndex((key, i) => i < center && key && unique.has(key))
  const end = keys.findIndex((key, i) => i > center && key && unique.has(key))
  if (start === -1 || end === -1) {
    return null
  }
  const signature = keys[center]
  const signatures = keys.slice(start, end + 1)
  if (
    !signature ||
    !signatures.every((key): key is string => !!key) ||
    signatures.indexOf(signature) !== signatures.lastIndexOf(signature)
  ) {
    return null
  }
  return {
    signatures,
    index,
    offset: center - start,
    blockCount: rows.length,
    twoBefore: keys[center - 2],
    twoAfter: keys[center + 2]
  }
}

function findPassage<T>(
  rows: readonly T[],
  passage: ReadingPassage,
  signatureOf: (row: T) => string | undefined
): number | null {
  const { signatures, index, offset, blockCount } = passage
  const first = signatures[0]
  const last = signatures.at(-1)
  if (!first || !last) {
    return null
  }
  const unique = uniqueIndices(rows, [first, last], signatureOf)
  const start = unique.get(first)
  if (start === undefined || start < 0 || unique.get(last) !== start + signatures.length - 1) {
    return null
  }
  const candidate = start + offset
  const shift = candidate - index
  const delta = rows.length - blockCount
  // Edits on opposite sides can cancel out. Require two intact neighbors on each side then.
  if (shift < Math.min(0, delta) || shift > Math.max(0, delta)) {
    if (
      candidate < 2 ||
      candidate + 2 >= rows.length ||
      !passage.twoBefore ||
      !passage.twoAfter ||
      signatureOf(rows[candidate - 2]) !== passage.twoBefore ||
      signatureOf(rows[candidate + 2]) !== passage.twoAfter
    ) {
      return null
    }
  }
  return signatures.every((key, i) => signatureOf(rows[start + i]) === key) ? candidate : null
}
