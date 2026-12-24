// DP alignment over optional Antigravity turns (unanswered steers and failed attempts).

import type { AntigravityPromptMatchCache } from './antigravity-transcript-prompt-digests'
import {
  antigravityAssistantsMatch as assistMatch,
  antigravityRewindIsConfirmed as rewindConfirmed,
  antigravityUserPromptsMatch as promptMatch,
  findAntigravityReconcileMatchedPrefix as prefixMatch,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const MAX_OPTIONAL_ALIGNMENT_CELLS = 262_144
const MAX_ALIGNMENT_COMPARISONS = 32_768
const MAX_ALIGNMENT_WORK_BYTES = 8 * 1024 * 1024
const UNREACHABLE = 0xffff

export type AntigravityTranscriptMatch = {
  journalTurns: readonly AntigravityJournalTurn[]
  matchedPrefix: number
  preservedTurnItemIds?: ReadonlySet<string>
  alignmentBudgetExceeded?: true
}

const isOptional = (t: AntigravityJournalTurn): boolean =>
  !t.importedOnly && (t.unansweredSteer || t.unrecordedFailure === true || Boolean(t.recordedRetry))

function failureMatch(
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
  for (const digest of [recorded.fullAssistDigest, recorded.boundedAssistDigest]) {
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

export function hasDirtyFailureInPrefix(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  prefix: number,
  cache: AntigravityPromptMatchCache
): boolean {
  for (let i = 0; i < prefix; i++) {
    if (failureMatch(journal[i]!, transcript, i, cache) === 'retry') {
      return true
    }
  }
  return false
}

function matchWithPreserved(
  journalTurns: readonly AntigravityJournalTurn[],
  matchedPrefix: number,
  omitted: readonly { turn: AntigravityJournalTurn }[],
  limit = omitted.length
): AntigravityTranscriptMatch {
  const ids = new Set<string>()
  for (let i = 0; i < limit; i++) {
    omitted[i]!.turn.turnItemIds.forEach((id) => ids.add(id))
  }
  return { journalTurns, matchedPrefix, ...(ids.size > 0 ? { preservedTurnItemIds: ids } : {}) }
}

/** Aligns optional turns (unanswered steers, failed attempts), minimizing dirty matches then skips. */
export function alignOptionalAntigravityTurns(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  base: { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number },
  cache: AntigravityPromptMatchCache,
  allowSuffixFallback = true
): AntigravityTranscriptMatch {
  const budget = allowSuffixFallback
    ? (cache.budget = {
        comparisonsLeft: MAX_ALIGNMENT_COMPARISONS,
        workBytesLeft: MAX_ALIGNMENT_WORK_BYTES,
        exceeded: false
      })
    : cache.budget
  const overBudget = (): AntigravityTranscriptMatch => ({ ...base, alignmentBudgetExceeded: true })
  const firstOpt = journal.findIndex(isOptional)
  if (firstOpt === -1 || firstOpt > transcript.length) {
    return base
  }
  for (let i = 0; i < firstOpt; i++) {
    if (!promptMatch(journal[i]!, transcript[i]!, cache)) {
      return budget?.exceeded ? overBudget() : base
    }
  }
  const rows = journal.length - firstOpt
  let width = 1
  for (let i = firstOpt; i < journal.length; i++) {
    width += Number(isOptional(journal[i]!))
  }
  if (rows * width > MAX_OPTIONAL_ALIGNMENT_CELLS) {
    const raw = allowSuffixFallback ? prefixMatch(journal, transcript, 0, cache) : 0
    if (!budget?.exceeded && raw > 0 && !hasDirtyFailureInPrefix(journal, transcript, raw, cache)) {
      const tailJ = journal.slice(raw)
      const tail = alignOptionalAntigravityTurns(
        tailJ,
        transcript.slice(raw),
        { journalTurns: tailJ, matchedPrefix: 0 },
        cache,
        false
      )
      if (!tail.alignmentBudgetExceeded && tail.matchedPrefix === tail.journalTurns.length) {
        return {
          journalTurns: [...journal.slice(0, raw), ...tail.journalTurns],
          matchedPrefix: raw + tail.matchedPrefix,
          ...(tail.preservedTurnItemIds ? { preservedTurnItemIds: tail.preservedTurnItemIds } : {})
        }
      }
    }
    return overBudget()
  }

  const choice = new Uint8Array(rows * width)
  let prev = new Uint16Array(width).fill(UNREACHABLE)
  let next = new Uint16Array(width)
  prev[0] = 0
  let maxSkip = 0
  let completed = 0
  for (let row = 0; row < rows && !budget?.exceeded; row++) {
    const i = firstOpt + row
    const turn = journal[i]!
    const opt = isOptional(turn)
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
      const failure = matches && failureMatch(turn, transcript, k, cache)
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
    return overBudget()
  }

  const endRow = completed - 1
  let bestS = 0
  for (let s = 1; s <= maxSkip; s++) {
    bestS = prev[s]! < prev[bestS]! ? s : bestS
  }
  const suffix: AntigravityJournalTurn[] = []
  const suffixIdx: number[] = []
  const omitted: { index: number; turn: AntigravityJournalTurn }[] = []
  for (let row = endRow, s = bestS; row >= 0; row--) {
    const idx = firstOpt + row
    if (choice[row * width + s] === 1) {
      suffix.push(journal[idx]!)
      suffixIdx.push(idx)
    } else {
      omitted.push({ index: idx, turn: journal[idx]! })
      s--
    }
  }
  suffix.reverse()
  suffixIdx.reverse()
  omitted.reverse()
  const idxAt = (p: number): number => (p < firstOpt ? p : suffixIdx[p - firstOpt]!)
  const aligned = [...journal.slice(0, firstOpt), ...suffix]
  const candidate = [...aligned, ...journal.slice(firstOpt + endRow + 1)]
  let prefix = prefixMatch(candidate, transcript, aligned.length, cache)
  if (budget?.exceeded) {
    return overBudget()
  }
  // Never back up over an imported-only turn that precedes an omitted native turn.
  const lastOmitted = omitted.at(-1)?.index ?? -1
  if (prefix < aligned.length && idxAt(prefix) < lastOmitted) {
    prefix = aligned.length
    for (
      let c = aligned.length;
      c > 0 && idxAt(c - 1) > lastOmitted && candidate[c - 1]!.importedOnly;
      c--
    ) {
      prefix = assistMatch(candidate[c - 1]!, transcript[c - 1]!) ? prefix : c - 1
    }
  }

  const unskipTail = (entryIndex: number, keptPos: number) => {
    const tailJ = journal.slice(entryIndex)
    const tailT = transcript.slice(keptPos, keptPos + tailJ.length)
    return { tailJ, tailT, tailPrefix: prefixMatch(tailJ, tailT, 0, cache) }
  }
  // Reject skipping a reply-less failure when doing so pairs a replied retry onto a reply-less transcript step.
  let lastGap = -1
  for (let i = omitted.length ? prefix - 1 : -1; i >= firstOpt && lastGap === -1; i--) {
    lastGap = aligned[i]!.hasAssistText && !transcript[i]!.hasAssistText ? i : -1
  }
  for (
    let o = 0, keptPos = firstOpt;
    lastGap !== -1 && o < omitted.length && !budget?.exceeded;
    o++
  ) {
    const entry = omitted[o]!
    while (keptPos < aligned.length && idxAt(keptPos) < entry.index) {
      keptPos++
    }
    if (keptPos > lastGap || keptPos >= aligned.length) {
      break
    }
    let gapIdx = -1
    const end = Math.min(prefix, keptPos + journal.length - entry.index)
    for (let i = keptPos; i < end && gapIdx === -1; i++) {
      const turn = journal[entry.index + (i - keptPos)]!
      if (
        !promptMatch(turn, transcript[i]!, cache) ||
        failureMatch(turn, transcript, i, cache) === 'retry'
      ) {
        break
      }
      gapIdx =
        aligned[i]!.hasAssistText && !transcript[i]!.hasAssistText && !turn.hasAssistText ? i : -1
    }
    if (gapIdx === -1) {
      continue
    }
    const { tailJ, tailPrefix } = unskipTail(entry.index, keptPos)
    const nextPrefix = keptPos + tailPrefix
    let losesReplied = Boolean(budget?.exceeded)
    for (let a = gapIdx + 1; a < prefix && !losesReplied; a++) {
      const t = aligned[a]!
      losesReplied =
        keptPos + (idxAt(a) - entry.index) >= nextPrefix &&
        !t.importedOnly &&
        t.hasAssistText &&
        assistMatch(t, transcript[a]!)
    }
    if (!losesReplied) {
      return matchWithPreserved([...aligned.slice(0, keptPos), ...tailJ], nextPrefix, omitted, o)
    }
  }
  if (budget?.exceeded) {
    return overBudget()
  }
  if (prefix === candidate.length) {
    return { journalTurns: candidate, matchedPrefix: prefix }
  }
  const firstRewound =
    prefix < aligned.length ? idxAt(prefix) : firstOpt + endRow + 1 + (prefix - aligned.length)
  const omittedBefore = omitted.filter((e) => e.index < firstRewound)
  // Before tombstoning native turns, confirm that unskipping an omitted turn would not align a later native turn.
  if (
    omittedBefore.length > 0 &&
    candidate.some((t, i) => i >= prefix && !t.importedOnly) &&
    rewindConfirmed(candidate, transcript, prefix, cache)
  ) {
    for (let i = 0, keptPos = firstOpt; i < omittedBefore.length && !budget?.exceeded; i++) {
      const entry = omittedBefore[i]!
      while (keptPos < aligned.length && idxAt(keptPos) < entry.index) {
        keptPos++
      }
      const { tailJ, tailT, tailPrefix } = unskipTail(entry.index, keptPos)
      const confirmed = rewindConfirmed(tailJ, tailT, tailPrefix, cache)
      if (!budget?.exceeded && !confirmed) {
        return {
          journalTurns: [...aligned.slice(0, keptPos), ...tailJ],
          matchedPrefix: keptPos + tailPrefix
        }
      }
    }
  }
  return budget?.exceeded ? overBudget() : matchWithPreserved(candidate, prefix, omittedBefore)
}
