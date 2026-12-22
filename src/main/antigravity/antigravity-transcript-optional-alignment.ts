// DP alignment over optional Antigravity turns (unanswered steers and output-less failed turns).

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
  !t.importedOnly && (t.unansweredSteer || t.unrecordedFailure === true)
const isDirty = (j: AntigravityJournalTurn, tr: AntigravityTranscriptTurn): boolean =>
  j.unrecordedFailure === true && tr.hasAssistText

export function hasDirtyFailureInPrefix(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  prefix: number
): boolean {
  for (let i = 0; i < prefix; i++) {
    if (isDirty(journal[i]!, transcript[i]!)) {
      return true
    }
  }
  return false
}

function replyMatchesPreviousStep(
  aligned: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  index: number,
  cache: AntigravityPromptMatchCache
): boolean {
  const retry = aligned[index]!
  const window = retry.successWindow
  const prior = transcript[index - 1]
  const sentAt = prior?.user?.observedAt
  const nextAt = transcript[index]!.user?.observedAt
  return (
    window !== undefined &&
    prior !== undefined &&
    sentAt !== undefined &&
    sentAt >= window.sentAt &&
    nextAt !== undefined &&
    nextAt >= window.completedAt &&
    !assistMatch(aligned[index - 1]!, prior) &&
    assistMatch(retry, prior) &&
    prior.assistants.length > 0 &&
    prior.assistants.every(
      ({ observedAt }) =>
        observedAt !== undefined && observedAt >= sentAt && observedAt <= window.completedAt
    ) &&
    promptMatch(retry, prior, cache)
  )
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

/** Aligns optional turns (unanswered steers, output-less failures), minimizing dirty matches then skips. */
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
    if (!budget?.exceeded && raw > 0 && !hasDirtyFailureInPrefix(journal, transcript, raw)) {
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
      if (k < transcript.length && promptMatch(turn, transcript[k]!, cache)) {
        const cost = prior + Number(isDirty(turn, transcript[k]!))
        if (cost < next[s]!) {
          next[s] = cost
          choice[row * width + s] = 1
          nextMax = Math.max(nextMax, s)
        }
      }
      if (opt && s + 1 < width && prior < next[s + 1]!) {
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
      if (!promptMatch(turn, transcript[i]!, cache) || isDirty(turn, transcript[i]!)) {
        break
      }
      gapIdx =
        aligned[i]!.hasAssistText && !transcript[i]!.hasAssistText && !turn.hasAssistText ? i : -1
    }
    if (gapIdx === -1) {
      continue
    }
    const { tailJ, tailT, tailPrefix } = unskipTail(entry.index, keptPos)
    // Keep the retry if the preceding step proves its reply and both paths confirm any later rewind.
    if (
      tailJ[tailPrefix] === aligned[gapIdx] &&
      replyMatchesPreviousStep(aligned, transcript, gapIdx, cache) &&
      aligned.slice(gapIdx + 1, prefix).every((turn) => turn.importedOnly) &&
      rewindConfirmed(tailJ, tailT, tailPrefix, cache) &&
      rewindConfirmed(candidate, transcript, prefix, cache) &&
      !budget?.exceeded
    ) {
      return matchWithPreserved(candidate, prefix, omitted)
    }
    const nextPrefix = keptPos + tailPrefix
    let losesReplied = Boolean(budget?.exceeded)
    for (let a = gapIdx + 1; a < prefix && !losesReplied; a++) {
      const t = aligned[a]!
      losesReplied =
        keptPos + (idxAt(a) - entry.index) >= nextPrefix &&
        !t.importedOnly &&
        !isOptional(t) &&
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
