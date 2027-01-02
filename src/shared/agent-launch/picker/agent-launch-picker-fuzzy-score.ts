import { isWithinOnePickerEdit } from './agent-launch-picker-edit'
import type { PickerMatchTarget } from './agent-launch-picker-match'

export const PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH = 3
export const SCORE_EXACT = 40
export const SCORE_PREFIX = 32
export const SCORE_TYPO = 26
const SCORE_SPLIT_BASE = 23
const SCORE_SPLIT_TYPO = 21
const SCORE_SUBSEQUENCE = 19
export const SCORE_TYPO_TWO = 16

const PICKER_FUZZY_SPLIT_MIN_LENGTH = 4
const PICKER_FUZZY_SPLIT_MAX_LENGTH = 16
const PICKER_FUZZY_SPLIT_TYPO_MAX_LENGTH = 12
const PICKER_FUZZY_SUBSEQUENCE_MAX_GAP = 16
const PICKER_FUZZY_SUBSEQUENCE_MAX_TOTAL_GAP_FACTOR = 8
const PICKER_FUZZY_SUBSEQUENCE_START_PENALTY = 0.04
const PICKER_FUZZY_SUBSEQUENCE_MAX_START_PENALTY = 0.8

// Why: a 3-character abbreviation must be initials across word starts, or a prefix letter plus
// an inner letter of the first word followed by another word's initial ("dsf" = d(s)eek + flash).
// Trying every valid middle and word-start last letter instead of the first greedy match lets "gfl"
// skip the `l` inside "Flash" and use the `l` that starts "Lite", while still rejecting scattered
// cross-word matches such as "and" inside amd-token-factory/DeepSeek.
function initialsFromStart(term: string, target: PickerMatchTarget, start: number): number {
  const { joined, wordStarts } = target
  let firstWordEnd = joined.length
  for (let index = start + 1; index < joined.length; index += 1) {
    if (wordStarts[index] === 1) {
      firstWordEnd = index
      break
    }
  }
  const middleChar = term.charCodeAt(1)
  const lastChar = term.charCodeAt(2)
  const maxMiddleIndex = Math.min(joined.length - 1, start + PICKER_FUZZY_SUBSEQUENCE_MAX_GAP + 1)
  const maxTotalGap = term.length * PICKER_FUZZY_SUBSEQUENCE_MAX_TOTAL_GAP_FACTOR
  const startPenalty = Math.min(
    PICKER_FUZZY_SUBSEQUENCE_MAX_START_PENALTY,
    start * PICKER_FUZZY_SUBSEQUENCE_START_PENALTY
  )
  let best = 0
  for (let middleIndex = start + 1; middleIndex <= maxMiddleIndex; middleIndex += 1) {
    if (joined.charCodeAt(middleIndex) !== middleChar) {
      continue
    }
    const middleIsBoundary = wordStarts[middleIndex] === 1
    if (!middleIsBoundary && middleIndex >= firstWordEnd) {
      continue
    }
    const maxLastIndex = Math.min(
      joined.length - 1,
      middleIndex + PICKER_FUZZY_SUBSEQUENCE_MAX_GAP + 1,
      start + maxTotalGap + 2
    )
    for (let lastIndex = middleIndex + 1; lastIndex <= maxLastIndex; lastIndex += 1) {
      if (wordStarts[lastIndex] !== 1 || joined.charCodeAt(lastIndex) !== lastChar) {
        continue
      }
      const boundaryRatio = (middleIsBoundary ? 3 : 2) / term.length
      const totalGap = lastIndex - start - 2
      const score =
        SCORE_SUBSEQUENCE + boundaryRatio * 1.5 - Math.min(1.5, totalGap * 0.08) - startPenalty
      if (score > best) {
        best = score
      }
    }
  }
  return best
}

function subsequenceFromStart(term: string, target: PickerMatchTarget, start: number): number {
  if (term.length === PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH) {
    return initialsFromStart(term, target, start)
  }
  const { joined, wordStarts } = target
  let termIndex = 1
  let lastIndex = start
  let boundaryHits = 1
  let totalGap = 0
  for (let index = start + 1; index < joined.length && termIndex < term.length; index += 1) {
    if (joined.charCodeAt(index) !== term.charCodeAt(termIndex)) {
      continue
    }
    const gap = index - lastIndex - 1
    if (gap > PICKER_FUZZY_SUBSEQUENCE_MAX_GAP) {
      return 0
    }
    totalGap += gap
    if (wordStarts[index] === 1) {
      boundaryHits += 1
    }
    lastIndex = index
    termIndex += 1
  }
  if (termIndex < term.length) {
    return 0
  }
  if (totalGap > term.length * PICKER_FUZZY_SUBSEQUENCE_MAX_TOTAL_GAP_FACTOR) {
    return 0
  }
  const boundaryRatio = boundaryHits / term.length
  if (boundaryRatio < 0.5) {
    return 0
  }
  const startPenalty = Math.min(
    PICKER_FUZZY_SUBSEQUENCE_MAX_START_PENALTY,
    start * PICKER_FUZZY_SUBSEQUENCE_START_PENALTY
  )
  return SCORE_SUBSEQUENCE + boundaryRatio * 1.5 - Math.min(1.5, totalGap * 0.08) - startPenalty
}

/** Best constrained subsequence score over every word-start position of the first term character. */
export function subsequenceScore(term: string, target: PickerMatchTarget): number {
  if (term.length < PICKER_FUZZY_SUBSEQUENCE_MIN_LENGTH || term.length > target.joined.length) {
    return 0
  }
  const { joined, wordStarts } = target
  let best = 0
  for (let index = 0; index < joined.length; index += 1) {
    if (wordStarts[index] === 1 && joined.charCodeAt(index) === term.charCodeAt(0)) {
      const score = subsequenceFromStart(term, target, index)
      if (score > best) {
        best = score
      }
    }
  }
  return best
}

/** Exact or prefix score for `term[start..end)` against `word`; no substring allocation. */
function partMatch(word: string, term: string, start: number, end: number): number {
  const length = end - start
  if (word.length === length) {
    for (let index = 0; index < length; index += 1) {
      if (word.charCodeAt(index) !== term.charCodeAt(start + index)) {
        return 0
      }
    }
    return SCORE_EXACT
  }
  if (length >= 2 && word.length > length) {
    for (let index = 0; index < length; index += 1) {
      if (word.charCodeAt(index) !== term.charCodeAt(start + index)) {
        return 0
      }
    }
    return SCORE_PREFIX
  }
  return 0
}

function directSplitScore(term: string, words: readonly string[], length: number): number {
  let best = 0
  for (let split = 2; split <= length - 2; split += 1) {
    let left1 = 0
    let left1Index = -1
    let left2 = 0
    let left2Index = -1
    let right1 = 0
    let right1Index = -1
    let right2 = 0
    let right2Index = -1
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]
      const left = partMatch(word, term, 0, split)
      if (left > left1) {
        left2 = left1
        left2Index = left1Index
        left1 = left
        left1Index = index
      } else if (left > left2) {
        left2 = left
        left2Index = index
      }
      const right = partMatch(word, term, split, length)
      if (right > right1) {
        right2 = right1
        right2Index = right1Index
        right1 = right
        right1Index = index
      } else if (right > right2) {
        right2 = right
        right2Index = index
      }
    }
    if (!left1 || !right1) {
      continue
    }
    let pair = 0
    if (left1Index !== right1Index) {
      pair = left1 + right1
    } else {
      if (right2 && left1Index !== right2Index) {
        pair = Math.max(pair, left1 + right2)
      }
      if (left2 && left2Index !== right1Index) {
        pair = Math.max(pair, left2 + right1)
      }
    }
    if (pair > 0) {
      const score = SCORE_SPLIT_BASE + (pair - 64) / 8
      if (score > best) {
        best = score
      }
    }
  }
  return best
}

function typoSplitScore(term: string, words: readonly string[], length: number): number {
  let best = 0
  // One half may carry a single typo, and only when the other half matches exactly or by prefix.
  for (let split = 2; split <= length - 2; split += 1) {
    // Two direct candidates per half, as in directSplitScore: when the best candidate is also the
    // typo word, the second can still supply the direct half from a distinct word.
    let left1 = 0
    let left1Index = -1
    let left2 = 0
    let left2Index = -1
    let right1 = 0
    let right1Index = -1
    let right2 = 0
    let right2Index = -1
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]
      const left = partMatch(word, term, 0, split)
      if (left > left1) {
        left2 = left1
        left2Index = left1Index
        left1 = left
        left1Index = index
      } else if (left > left2) {
        left2 = left
        left2Index = index
      }
      const right = partMatch(word, term, split, length)
      if (right > right1) {
        right2 = right1
        right2Index = right1Index
        right1 = right
        right1Index = index
      } else if (right > right2) {
        right2 = right
        right2Index = index
      }
    }
    const leftLength = split
    const rightLength = length - split
    if (left1 && rightLength >= 3) {
      const part = term.slice(split)
      for (let index = 0; index < words.length; index += 1) {
        const direct = left1Index !== index ? left1 : left2Index !== index ? left2 : 0
        if (!direct) {
          continue
        }
        const word = words[index]
        if (Math.abs(word.length - rightLength) > 1) {
          continue
        }
        if (isWithinOnePickerEdit(part, word)) {
          const score = SCORE_SPLIT_TYPO + (direct === SCORE_EXACT ? 0.8 : 0)
          if (score > best) {
            best = score
          }
        }
      }
    }
    if (right1 && leftLength >= 3) {
      const part = term.slice(0, split)
      for (let index = 0; index < words.length; index += 1) {
        const direct = right1Index !== index ? right1 : right2Index !== index ? right2 : 0
        if (!direct) {
          continue
        }
        const word = words[index]
        if (Math.abs(word.length - leftLength) > 1) {
          continue
        }
        if (isWithinOnePickerEdit(part, word)) {
          const score = SCORE_SPLIT_TYPO + (direct === SCORE_EXACT ? 0.8 : 0)
          if (score > best) {
            best = score
          }
        }
      }
    }
  }
  return best
}

/** Splits an unseparated "hy" + "amd" token across distinct words, allowing at most one 1-edit half. */
export function splitWordScore(term: string, words: readonly string[]): number {
  const length = term.length
  if (
    length < PICKER_FUZZY_SPLIT_MIN_LENGTH ||
    length > PICKER_FUZZY_SPLIT_MAX_LENGTH ||
    words.length < 2
  ) {
    return 0
  }
  const direct = directSplitScore(term, words, length)
  if (direct > 0 || length > PICKER_FUZZY_SPLIT_TYPO_MAX_LENGTH) {
    return direct
  }
  return typoSplitScore(term, words, length)
}
