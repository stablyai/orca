// The keep-or-skip DP table behind optional Antigravity turn alignment.

import type { AntigravityPromptMatchCache } from './antigravity-transcript-prompt-digests'
import {
  antigravityAssistantsMatch as assistMatch,
  antigravityUserPromptsMatch as promptMatch,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const UNREACHABLE = 0xffff

export const isOptionalAntigravityTurn = (t: AntigravityJournalTurn): boolean =>
  !t.importedOnly && (t.unansweredSteer || t.unrecordedFailure === true || Boolean(t.recordedRetry))

/** Whether the recorded turn proves this failed attempt was retried ('either': it may be this attempt). */
export function antigravityFailureMatch(
  turn: AntigravityJournalTurn,
  transcript: readonly AntigravityTranscriptTurn[],
  index: number,
  cache: AntigravityPromptMatchCache
): 'retry' | 'either' | undefined {
  const recorded = transcript[index]!
  if (turn.unrecordedFailure && recorded.hasAssistText) {
    return 'retry'
  }
  const retry = turn.recordedRetry
  if (!retry) {
    return undefined
  }
  const next = transcript[index + 1]
  const ownReply = turn.hasAssistText && assistMatch(turn, recorded)
  const kept = recorded.discards?.keptText
  for (const digest of [
    recorded.fullAssistDigest,
    recorded.boundedAssistDigest,
    kept?.fullAssistDigest,
    kept?.boundedAssistDigest
  ]) {
    if (digest && (retry.answers?.get(digest) ?? -1) > retry.index) {
      // Identical replies favor keeping both attempts unless skipping one preserves more turns.
      return ownReply ||
        (next &&
          (next.fullAssistDigest === digest || next.boundedAssistDigest === digest) &&
          promptMatch(turn, next, cache))
        ? 'either'
        : 'retry'
    }
  }
  // A reply after a silent failure or the next native prompt can identify a retry despite reply drift.
  const resumed = next && retry.following && !ownReply && promptMatch(retry.following, next, cache)
  const answered = retry.answers && recorded.hasAssistText && !turn.hasAssistText
  return resumed || answered ? 'either' : undefined
}

export type OmittedTurn = { index: number; turn: AntigravityJournalTurn }

export type OptionalAlignment = {
  /** Kept turns, starting with the ones before the first optional turn. */
  aligned: AntigravityJournalTurn[]
  omitted: OmittedTurn[]
  /** The journal index of an aligned position. */
  indexAt: (position: number) => number
  /** The first journal index the transcript did not reach. */
  end: number
}

/** Cheapest way to keep or skip each turn from `firstOpt`, or null once over budget. */
export function solveOptionalAlignment(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  firstOpt: number,
  width: number,
  cache: AntigravityPromptMatchCache
): OptionalAlignment | null {
  const { budget } = cache
  const rows = journal.length - firstOpt
  const choice = new Uint8Array(rows * width)
  let prev = new Uint16Array(width).fill(UNREACHABLE)
  let next = new Uint16Array(width)
  prev[0] = 0
  let maxSkip = 0
  let completed = 0
  for (let row = 0; row < rows && !budget?.exceeded; row++) {
    const i = firstOpt + row
    const turn = journal[i]!
    const opt = isOptionalAntigravityTurn(turn)
    next.fill(UNREACHABLE)
    let nextMax = -1
    for (let s = 0; s <= maxSkip && !budget?.exceeded; s++) {
      const prior = prev[s]!
      if (prior === UNREACHABLE) {
        continue
      }
      const k = i - s
      const recorded = transcript[k]
      const matches = recorded && promptMatch(turn, recorded, cache)
      const failure = matches && antigravityFailureMatch(turn, transcript, k, cache)
      if (matches) {
        const cost = prior + Number(failure === 'retry')
        if (cost < next[s]!) {
          next[s] = cost
          choice[row * width + s] = 1
          nextMax = Math.max(nextMax, s)
        }
      }
      // Output-bearing failures require evidence that agy recorded the retry.
      if (
        opt &&
        s + 1 < width &&
        prior < next[s + 1]! &&
        (!turn.recordedRetry || turn.unrecordedFailure || failure)
      ) {
        next[s + 1] = prior
        choice[row * width + s + 1] = 2
        nextMax = Math.max(nextMax, s + 1)
      }
    }
    if (nextMax === -1) {
      break
    }
    completed = row + 1
    ;[prev, next] = [next, prev]
    maxSkip = nextMax
  }
  if (budget?.exceeded) {
    return null
  }

  let skips = 0
  for (let s = 1; s <= maxSkip; s++) {
    skips = prev[s]! < prev[skips]! ? s : skips
  }
  const kept: number[] = []
  const omitted: OmittedTurn[] = []
  for (let row = completed - 1; row >= 0; row--) {
    const index = firstOpt + row
    if (choice[row * width + skips] === 1) {
      kept.push(index)
    } else {
      omitted.push({ index, turn: journal[index]! })
      skips--
    }
  }
  kept.reverse()
  omitted.reverse()
  return {
    aligned: [...journal.slice(0, firstOpt), ...kept.map((index) => journal[index]!)],
    omitted,
    indexAt: (position) => (position < firstOpt ? position : kept[position - firstOpt]!),
    end: firstOpt + completed
  }
}
