import {
  collectOptionalAlignmentEndpoints,
  collectPreservedTurnItemIds,
  consumesRepliedTurnWithFailure,
  finalizePartialOptionalAlignment,
  findFirstUnanchoredDirtyFailure,
  findUnconfirmedUnskippedRewind,
  isOptionalAntigravityTurn,
  reconstructOptionalAlignmentPrefix,
  type OmittedAntigravityTurn,
  type OptionalAlignmentResult
} from './antigravity-transcript-optional-alignment-guards'
import { findReplyMatchedUnskippedFailure } from './antigravity-transcript-optional-alignment-reply-guard'
import {
  antigravityRewindIsConfirmed,
  antigravityUserPromptsMatch,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const MAX_OPTIONAL_ALIGNMENT_CELLS = 65_536

export { collectPreservedTurnItemIds, isOptionalAntigravityTurn, type OptionalAlignmentResult }

type ConfirmedPartial = {
  endRow: number
  rawCandidate: AntigravityJournalTurn[]
  rawMatchedPrefix: number
  keptIndices: number[]
  omitted: OmittedAntigravityTurn[]
}

export function alignPreservingRequiredTurns(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  exactDigestCache = new Map<string, string>()
): OptionalAlignmentResult {
  const firstOptional = journalTurns.findIndex(isOptionalAntigravityTurn)
  const recorded = transcriptTurns.length
  if (firstOptional === -1 || firstOptional > recorded) {
    return { kind: 'no-match' }
  }
  for (let i = 0; i < firstOptional; i++) {
    if (!antigravityUserPromptsMatch(journalTurns[i]!, transcriptTurns[i]!, exactDigestCache)) {
      return { kind: 'no-match' }
    }
  }
  const optionalCount = journalTurns.slice(firstOptional).filter(isOptionalAntigravityTurn).length
  const rows = journalTurns.length - firstOptional
  const width = optionalCount + 1
  if (rows * width > MAX_OPTIONAL_ALIGNMENT_CELLS) {
    return { kind: 'budget-exceeded' }
  }
  const choice = new Uint8Array(rows * width)
  const cleanChoice = new Uint8Array(rows * width)
  let prev = new Uint8Array(width)
  let next = new Uint8Array(width)
  let cleanPrev = new Uint8Array(width)
  let cleanNext = new Uint8Array(width)
  prev[0] = 1
  cleanPrev[0] = 1
  let maxPrevSkip = 0
  let completedRows = 0
  let cleanCompletedRows = 0
  let bestMatchedK = firstOptional
  let bestCleanMatchedK = firstOptional

  for (let row = 0; row < rows; row++) {
    const i = firstOptional + row
    const turn = journalTurns[i]!
    const optional = isOptionalAntigravityTurn(turn)
    next.fill(0)
    cleanNext.fill(0)
    let nextMaxSkip = -1
    let cleanAlive = false
    for (let s = 0; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const k = i - s
      const canMatchFull = k < recorded && next[s] === 0
      const canMatchClean =
        cleanPrev[s] === 1 &&
        k < recorded &&
        cleanNext[s] === 0 &&
        !(turn.unrecordedFailure === true && transcriptTurns[k]!.hasAssistText)
      if (
        (canMatchFull || canMatchClean) &&
        antigravityUserPromptsMatch(turn, transcriptTurns[k]!, exactDigestCache)
      ) {
        if (canMatchFull) {
          next[s] = 1
          choice[row * width + s] = 1
          nextMaxSkip = Math.max(nextMaxSkip, s)
          bestMatchedK = Math.max(bestMatchedK, k + 1)
        }
        if (canMatchClean) {
          cleanNext[s] = 1
          cleanChoice[row * width + s] = 1
          cleanAlive = true
          bestCleanMatchedK = Math.max(bestCleanMatchedK, k + 1)
        }
      }
      if (optional && s + 1 < width) {
        if (next[s + 1] === 0) {
          next[s + 1] = 1
          choice[row * width + s + 1] = 2
          nextMaxSkip = Math.max(nextMaxSkip, s + 1)
        }
        if (cleanPrev[s] === 1 && cleanNext[s + 1] === 0) {
          cleanNext[s + 1] = 1
          cleanChoice[row * width + s + 1] = 2
          cleanAlive = true
        }
      }
    }
    if (cleanAlive) {
      cleanCompletedRows = row + 1
      ;[cleanPrev, cleanNext] = [cleanNext, cleanPrev]
    } else if (cleanCompletedRows === row) {
      cleanPrev.fill(0)
    }
    if (nextMaxSkip === -1) {
      break
    }
    completedRows = row + 1
    ;[prev, next] = [next, prev]
    maxPrevSkip = nextMaxSkip
  }

  const reconstructPrefix = (endRow: number, finalS: number, table: Uint8Array = choice) =>
    reconstructOptionalAlignmentPrefix(journalTurns, firstOptional, width, endRow, finalS, table)
  const prefixOf = (turns: readonly AntigravityJournalTurn[], start: number) =>
    findAntigravityReconcileMatchedPrefix(turns, transcriptTurns, start, exactDigestCache)
  const confirmed = (turns: readonly AntigravityJournalTurn[], prefix: number) =>
    antigravityRewindIsConfirmed(turns, transcriptTurns, prefix, exactDigestCache)

  const findReplyGuard = (
    turns: readonly AntigravityJournalTurn[],
    idx: readonly number[],
    omit: readonly OmittedAntigravityTurn[],
    prefix: number
  ) =>
    findReplyMatchedUnskippedFailure(
      journalTurns,
      transcriptTurns,
      turns,
      idx,
      prefix < idx.length ? omit.filter((e) => e.index < idx[prefix]!) : omit,
      prefix,
      exactDigestCache
    )

  if (completedRows === rows) {
    let fallbackMatch: OptionalAlignmentResult | undefined
    for (let s = 0; s <= maxPrevSkip; s++) {
      if (prev[s] === 0) {
        continue
      }
      const { keptPrefix, keptIndices, omitted } = reconstructPrefix(rows - 1, s)
      const len = keptPrefix.length
      if (prefixOf(keptPrefix, len) !== len) {
        continue
      }
      const replyMatched = findReplyGuard(keptPrefix, keptIndices, omitted, len)
      if (replyMatched) {
        return replyMatched
      }
      const candidate = findUnconfirmedUnskippedRewind(
        journalTurns,
        transcriptTurns,
        keptPrefix,
        keptIndices,
        omitted,
        len,
        exactDigestCache
      ) ?? { kind: 'matched', journalTurns: keptPrefix, matchedPrefix: len }
      if (consumesRepliedTurnWithFailure(keptPrefix, transcriptTurns, len)) {
        if (
          candidate.kind !== 'matched' ||
          findFirstUnanchoredDirtyFailure(keptPrefix, transcriptTurns, len) === -1
        ) {
          fallbackMatch ??= candidate
        }
        continue
      }
      return candidate
    }
    if (fallbackMatch) {
      return fallbackMatch
    }
  }

  let bestConfirmed: ConfirmedPartial | undefined
  for (const { endRow, s } of collectOptionalAlignmentEndpoints(
    bestMatchedK,
    firstOptional,
    width,
    choice,
    completedRows
  )) {
    const { keptPrefix, keptIndices, omitted } = reconstructPrefix(endRow, s)
    const rawCandidate = [...keptPrefix, ...journalTurns.slice(firstOptional + endRow + 1)]
    const rawMatchedPrefix = prefixOf(rawCandidate, bestMatchedK)
    if (!confirmed(rawCandidate, rawMatchedPrefix)) {
      // Preserve raw candidate so downstream rewind confirmation keeps protecting later aligned turns.
      return { kind: 'partial', journalTurns: rawCandidate, matchedPrefix: rawMatchedPrefix }
    }
    if (
      !bestConfirmed ||
      rawMatchedPrefix > bestConfirmed.rawMatchedPrefix ||
      (rawMatchedPrefix === bestConfirmed.rawMatchedPrefix && endRow > bestConfirmed.endRow)
    ) {
      bestConfirmed = { endRow, rawCandidate, rawMatchedPrefix, keptIndices, omitted }
    }
  }

  if (!bestConfirmed) {
    return { kind: 'no-match' }
  }

  const { rawCandidate, rawMatchedPrefix, keptIndices, omitted } = bestConfirmed
  let effectiveMatchedPrefix = rawMatchedPrefix
  while (
    effectiveMatchedPrefix > 0 &&
    rawCandidate[effectiveMatchedPrefix - 1]!.unrecordedFailure === true &&
    transcriptTurns[effectiveMatchedPrefix - 1]!.hasAssistText === true
  ) {
    effectiveMatchedPrefix--
  }
  const finalize = (
    cand: AntigravityJournalTurn[],
    idx: number[],
    omit: OmittedAntigravityTurn[],
    prefix: number
  ) =>
    finalizePartialOptionalAlignment(
      journalTurns,
      transcriptTurns,
      cand,
      idx,
      omit,
      prefix,
      exactDigestCache
    )
  if (
    consumesRepliedTurnWithFailure(rawCandidate, transcriptTurns, effectiveMatchedPrefix) &&
    bestCleanMatchedK > firstOptional
  ) {
    const cleanEndpoints = collectOptionalAlignmentEndpoints(
      bestCleanMatchedK,
      firstOptional,
      width,
      cleanChoice,
      cleanCompletedRows
    )
    for (const { endRow, s } of cleanEndpoints.toReversed()) {
      const alt = reconstructPrefix(endRow, s, cleanChoice)
      const altPrefix = prefixOf(alt.keptPrefix, bestCleanMatchedK)
      const altCandidate = [...alt.keptPrefix, ...journalTurns.slice(firstOptional + endRow + 1)]
      if (
        !confirmed(altCandidate, altPrefix) ||
        findReplyGuard(altCandidate, alt.keptIndices, alt.omitted, altPrefix)
      ) {
        continue
      }
      const altFinal = finalize(altCandidate, alt.keptIndices, alt.omitted, altPrefix)
      if (altFinal.kind === 'partial' && confirmed(altFinal.journalTurns, altFinal.matchedPrefix)) {
        return altFinal
      }
    }
  }
  const unanchoredDirty = findFirstUnanchoredDirtyFailure(
    rawCandidate,
    transcriptTurns,
    effectiveMatchedPrefix
  )
  if (unanchoredDirty !== -1) {
    effectiveMatchedPrefix = unanchoredDirty
  }
  return (
    findReplyGuard(rawCandidate, keptIndices, omitted, effectiveMatchedPrefix) ??
    finalize(rawCandidate, keptIndices, omitted, effectiveMatchedPrefix)
  )
}
