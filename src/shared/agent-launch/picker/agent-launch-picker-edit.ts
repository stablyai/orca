export const PICKER_FUZZY_MAX_TERM_LENGTH = 32
const EDIT_BUFFER = 40

/** Damerau-Levenshtein distance <= 1: substitution, insertion, deletion, or adjacent transposition. */
export function isWithinOnePickerEdit(left: string, right: string): boolean {
  const leftLength = left.length
  const rightLength = right.length
  if (Math.abs(leftLength - rightLength) > 1) {
    return false
  }
  let shared = 0
  const minLength = Math.min(leftLength, rightLength)
  while (shared < minLength && left.charCodeAt(shared) === right.charCodeAt(shared)) {
    shared += 1
  }
  if (leftLength === rightLength) {
    if (shared === leftLength) {
      return true
    }
    let index = shared + 1
    while (index < leftLength && left.charCodeAt(index) === right.charCodeAt(index)) {
      index += 1
    }
    if (index === leftLength) {
      return true
    }
    if (
      shared + 1 < leftLength &&
      left.charCodeAt(shared) === right.charCodeAt(shared + 1) &&
      left.charCodeAt(shared + 1) === right.charCodeAt(shared)
    ) {
      index = shared + 2
      while (index < leftLength && left.charCodeAt(index) === right.charCodeAt(index)) {
        index += 1
      }
      return index === leftLength
    }
    return false
  }
  if (leftLength > rightLength) {
    let index = shared
    while (index < rightLength && left.charCodeAt(index + 1) === right.charCodeAt(index)) {
      index += 1
    }
    return index === rightLength
  }
  let index = shared
  while (index < leftLength && left.charCodeAt(index) === right.charCodeAt(index + 1)) {
    index += 1
  }
  return index === leftLength
}

const editPrev = new Int32Array(EDIT_BUFFER)
const editCur = new Int32Array(EDIT_BUFFER)
const editPrev2 = new Int32Array(EDIT_BUFFER)

/** Optimal string alignment distance, capped at `max` with banded rows and early exit. */
export function editDistanceAtMost(left: string, right: string, max: number): number {
  const leftLength = left.length
  const rightLength = right.length
  if (
    Math.abs(leftLength - rightLength) > max ||
    leftLength > PICKER_FUZZY_MAX_TERM_LENGTH ||
    rightLength >= EDIT_BUFFER
  ) {
    return max + 1
  }
  let prev = editPrev
  let cur = editCur
  let prev2 = editPrev2
  for (let j = 0; j <= rightLength; j += 1) {
    prev[j] = j <= max ? j : max + 1
  }
  let prevEnd = rightLength
  for (let i = 1; i <= leftLength; i += 1) {
    const jStart = Math.max(1, i - max)
    const jEnd = Math.min(rightLength, i + max)
    cur[0] = i <= max ? i : max + 1
    if (jStart > 1) {
      cur[jStart - 1] = max + 1
    }
    let rowMin = cur[0]
    for (let j = jStart; j <= jEnd; j += 1) {
      const cost = left.charCodeAt(i - 1) === right.charCodeAt(j - 1) ? 0 : 1
      const deletion = (j <= prevEnd ? prev[j] : max + 1) + 1
      const insertion = cur[j - 1] + 1
      const substitution = (j - 1 <= prevEnd ? prev[j - 1] : max + 1) + cost
      let distance = Math.min(deletion, insertion, substitution)
      if (
        i > 1 &&
        j > 1 &&
        left.charCodeAt(i - 1) === right.charCodeAt(j - 2) &&
        left.charCodeAt(i - 2) === right.charCodeAt(j - 1)
      ) {
        const transposition = prev2[j - 2] + 1
        if (transposition < distance) {
          distance = transposition
        }
      }
      cur[j] = distance
      if (distance < rowMin) {
        rowMin = distance
      }
    }
    if (rowMin > max) {
      return max + 1
    }
    const swap = prev2
    prev2 = prev
    prev = cur
    cur = swap
    prevEnd = jEnd
  }
  return rightLength <= prevEnd && prev[rightLength] <= max ? prev[rightLength] : max + 1
}
