// DP alignment over optional Antigravity turns (unanswered steers and failed attempts).

import type { AntigravityPromptMatchCache } from './antigravity-transcript-prompt-digests'
import {
  antigravityFailureMatch as failureMatch,
  isOptionalAntigravityTurn as isOptional,
  solveOptionalAlignment,
  type OmittedTurn,
  type OptionalAlignment
} from './antigravity-transcript-alignment-table'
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

export type AntigravityTranscriptMatch = {
  journalTurns: readonly AntigravityJournalTurn[]
  matchedPrefix: number
  preservedTurnItemIds?: ReadonlySet<string>
  alignmentBudgetExceeded?: true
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
  omitted: readonly OmittedTurn[],
  limit = omitted.length
): AntigravityTranscriptMatch {
  const ids = new Set<string>()
  for (let i = 0; i < limit; i++) {
    omitted[i]!.turn.turnItemIds.forEach((id) => ids.add(id))
  }
  return { journalTurns, matchedPrefix, ...(ids.size > 0 ? { preservedTurnItemIds: ids } : {}) }
}

/** Too many turns to align at once: accept the raw prefix when the rest aligns on its own. */
function alignAfterRawPrefix(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  cache: AntigravityPromptMatchCache
): AntigravityTranscriptMatch | null {
  const raw = prefixMatch(journal, transcript, 0, cache)
  if (
    cache.budget?.exceeded ||
    raw <= 0 ||
    hasDirtyFailureInPrefix(journal, transcript, raw, cache)
  ) {
    return null
  }
  const tailJ = journal.slice(raw)
  const tail = alignOptionalAntigravityTurns(
    tailJ,
    transcript.slice(raw),
    { journalTurns: tailJ, matchedPrefix: 0 },
    cache,
    false
  )
  if (tail.alignmentBudgetExceeded || tail.matchedPrefix !== tail.journalTurns.length) {
    return null
  }
  return {
    journalTurns: [...journal.slice(0, raw), ...tail.journalTurns],
    matchedPrefix: raw + tail.matchedPrefix,
    ...(tail.preservedTurnItemIds ? { preservedTurnItemIds: tail.preservedTurnItemIds } : {})
  }
}

/** The prefix may only back up over imported-only turns that follow every omitted turn. */
function backUpAfterOmitted(
  { aligned, indexAt }: OptionalAlignment,
  transcript: readonly AntigravityTranscriptTurn[],
  lastOmitted: number
): number {
  let prefix = aligned.length
  for (
    let c = aligned.length;
    c > 0 && indexAt(c - 1) > lastOmitted && aligned[c - 1]!.importedOnly;
    c--
  ) {
    prefix = assistMatch(aligned[c - 1]!, transcript[c - 1]!) ? prefix : c - 1
  }
  return prefix
}

/** The first aligned position at or past a journal index, scanning on from `from`. */
function alignedPositionOf(
  { aligned, indexAt }: OptionalAlignment,
  journalIndex: number,
  from: number
): number {
  let position = from
  while (position < aligned.length && indexAt(position) < journalIndex) {
    position++
  }
  return position
}

/** Aligns optional turns (unanswered steers, failed attempts), minimizing dirty matches then skips. */
export function alignOptionalAntigravityTurns(
  journal: readonly AntigravityJournalTurn[],
  transcript: readonly AntigravityTranscriptTurn[],
  base: { journalTurns: readonly AntigravityJournalTurn[]; matchedPrefix: number },
  cache: AntigravityPromptMatchCache,
  allowSuffixFallback = true
): AntigravityTranscriptMatch {
  if (allowSuffixFallback) {
    cache.budget = {
      comparisonsLeft: MAX_ALIGNMENT_COMPARISONS,
      workBytesLeft: MAX_ALIGNMENT_WORK_BYTES,
      exceeded: false
    }
  }
  const { budget } = cache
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
  let width = 1
  for (let i = firstOpt; i < journal.length; i++) {
    width += Number(isOptional(journal[i]!))
  }
  if ((journal.length - firstOpt) * width > MAX_OPTIONAL_ALIGNMENT_CELLS) {
    return (allowSuffixFallback && alignAfterRawPrefix(journal, transcript, cache)) || overBudget()
  }

  const alignment = solveOptionalAlignment(journal, transcript, firstOpt, width, cache)
  if (!alignment) {
    return overBudget()
  }
  const { aligned, omitted, indexAt, end } = alignment
  const candidate = [...aligned, ...journal.slice(end)]
  let prefix = prefixMatch(candidate, transcript, aligned.length, cache)
  if (budget?.exceeded) {
    return overBudget()
  }
  const lastOmitted = omitted.at(-1)?.index ?? -1
  if (prefix < aligned.length && indexAt(prefix) < lastOmitted) {
    prefix = backUpAfterOmitted(alignment, transcript, lastOmitted)
  }

  const unskipTail = (entryIndex: number, keptPos: number) => {
    const tailJ = journal.slice(entryIndex)
    const tailT = transcript.slice(keptPos, keptPos + tailJ.length)
    return { tailJ, tailT, tailPrefix: prefixMatch(tailJ, tailT, 0, cache) }
  }
  const repliedOnlyInJournal = (position: number): boolean =>
    aligned[position]!.hasAssistText && !transcript[position]!.hasAssistText

  /** Where keeping an omitted turn instead would settle a replied turn on a reply-less step. */
  const findUnskipGap = (entryIndex: number, keptPos: number): number => {
    const stop = Math.min(prefix, keptPos + journal.length - entryIndex)
    for (let i = keptPos; i < stop; i++) {
      const turn = journal[entryIndex + (i - keptPos)]!
      if (
        !promptMatch(turn, transcript[i]!, cache) ||
        failureMatch(turn, transcript, i, cache) === 'retry'
      ) {
        return -1
      }
      if (repliedOnlyInJournal(i) && !turn.hasAssistText) {
        return i
      }
    }
    return -1
  }

  // Reject skipping a reply-less failure when doing so pairs a replied retry onto a reply-less transcript step.
  const unskipReplylessFailure = (): AntigravityTranscriptMatch | null => {
    let lastGap = omitted.length ? prefix - 1 : -1
    while (lastGap >= firstOpt && !repliedOnlyInJournal(lastGap)) {
      lastGap--
    }
    if (lastGap < firstOpt) {
      return null
    }
    let keptPos = firstOpt
    for (let o = 0; o < omitted.length && !budget?.exceeded; o++) {
      const entry = omitted[o]!
      keptPos = alignedPositionOf(alignment, entry.index, keptPos)
      if (keptPos > lastGap || keptPos >= aligned.length) {
        return null
      }
      const gapIdx = findUnskipGap(entry.index, keptPos)
      if (gapIdx === -1) {
        continue
      }
      const { tailJ, tailPrefix } = unskipTail(entry.index, keptPos)
      const nextPrefix = keptPos + tailPrefix
      let losesReplied = Boolean(budget?.exceeded)
      for (let a = gapIdx + 1; a < prefix && !losesReplied; a++) {
        const t = aligned[a]!
        losesReplied =
          keptPos + (indexAt(a) - entry.index) >= nextPrefix &&
          !t.importedOnly &&
          t.hasAssistText &&
          assistMatch(t, transcript[a]!)
      }
      if (!losesReplied) {
        return matchWithPreserved([...aligned.slice(0, keptPos), ...tailJ], nextPrefix, omitted, o)
      }
    }
    return null
  }
  const unskipped = unskipReplylessFailure()
  if (unskipped) {
    return unskipped
  }
  if (budget?.exceeded) {
    return overBudget()
  }
  if (prefix === candidate.length) {
    return { journalTurns: candidate, matchedPrefix: prefix }
  }
  const firstRewound = prefix < aligned.length ? indexAt(prefix) : end + (prefix - aligned.length)
  const omittedBefore = omitted.filter((e) => e.index < firstRewound)
  // Before tombstoning native turns, confirm that unskipping an omitted turn would not align a later native turn.
  if (
    omittedBefore.length > 0 &&
    candidate.some((t, i) => i >= prefix && !t.importedOnly) &&
    rewindConfirmed(candidate, transcript, prefix, cache)
  ) {
    let keptPos = firstOpt
    for (let i = 0; i < omittedBefore.length && !budget?.exceeded; i++) {
      const entry = omittedBefore[i]!
      keptPos = alignedPositionOf(alignment, entry.index, keptPos)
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
