// Non-mutating turn overlay and finalization for incremental Antigravity transcript reads.

import {
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

type RawTurn = {
  user: DecodedAntigravityStep | null
  assistants: DecodedAntigravityStep[]
  sawSystemMessage?: true
  /** A failed planner response arrived without a content step; a following discard belongs to it. */
  contentlessFailedAttempt?: true
  /** Only failed assistant steps were recorded and a SYSTEM/ERROR_MESSAGE discarded them all. */
  dropped?: true
  finalized?: AntigravityTranscriptTurn
}
type SeenLoc = { turnIndex: number; assistantIndex?: number }

type TranscriptCounters = {
  retainedBytes: number
  heapBytes: number
  rawBytes: number
  rawLines: number
}

export type TranscriptReadState = TranscriptCounters & {
  rawTurns: RawTurn[]
  seenRecordIds: Map<string, SeenLoc>
}

/** Delta over `base` so failed or unterminated reads leave a cached checkpoint untouched. */
export type TranscriptReadOverlay = TranscriptCounters & {
  base: TranscriptReadState
  patchedTurns: Map<number, RawTurn>
  appendedTurns: RawTurn[]
  addedRecordIds: Map<string, SeenLoc>
}

export function createTranscriptOverlay(base?: TranscriptReadState): TranscriptReadOverlay {
  const state: TranscriptReadState = base ?? {
    rawTurns: [],
    seenRecordIds: new Map(),
    retainedBytes: 0,
    heapBytes: 0,
    rawBytes: 0,
    rawLines: 0
  }
  return {
    base: state,
    patchedTurns: new Map(),
    appendedTurns: [],
    addedRecordIds: new Map(),
    retainedBytes: state.retainedBytes,
    heapBytes: state.heapBytes,
    rawBytes: state.rawBytes,
    rawLines: state.rawLines
  }
}

function mutableOverlayTurn(overlay: TranscriptReadOverlay, index: number): RawTurn | undefined {
  const { base, patchedTurns, appendedTurns } = overlay
  const baseCount = base.rawTurns.length
  if (index >= baseCount) {
    return appendedTurns[index - baseCount]
  }
  let patched = patchedTurns.get(index)
  if (!patched && base.rawTurns[index]) {
    const orig = base.rawTurns[index]!
    patched = {
      user: orig.user,
      assistants: [...orig.assistants],
      ...(orig.sawSystemMessage ? { sawSystemMessage: true as const } : {}),
      ...(orig.contentlessFailedAttempt ? { contentlessFailedAttempt: true as const } : {}),
      ...(orig.dropped ? { dropped: true as const } : {})
    }
    patchedTurns.set(index, patched)
  }
  return patched
}

export function recordTranscriptSystemMessage(overlay: TranscriptReadOverlay): void {
  const { base, patchedTurns, appendedTurns } = overlay
  const baseCount = base.rawTurns.length
  const total = baseCount + appendedTurns.length
  if (total === 0) {
    return
  }
  const tailIndex = total - 1
  const existing =
    tailIndex < baseCount
      ? (patchedTurns.get(tailIndex) ?? base.rawTurns[tailIndex])
      : appendedTurns[tailIndex - baseCount]
  if (existing?.sawSystemMessage) {
    return
  }
  const current = mutableOverlayTurn(overlay, tailIndex)
  if (current) {
    current.sawSystemMessage = true
  }
}

/** Records a failed planner response that decoded to no content step, so its following discard consumes it. */
export function recordTranscriptContentlessFailedAttempt(overlay: TranscriptReadOverlay): void {
  const { base, appendedTurns } = overlay
  const total = base.rawTurns.length + appendedTurns.length
  if (total === 0) {
    return
  }
  const current = mutableOverlayTurn(overlay, total - 1)
  if (current) {
    current.contentlessFailedAttempt = true
  }
}

/** Drops the failed model step(s) an explicit SYSTEM/ERROR_MESSAGE says the provider discarded. */
export function recordTranscriptAttemptDiscard(overlay: TranscriptReadOverlay): void {
  const { base, appendedTurns, addedRecordIds } = overlay
  const baseCount = base.rawTurns.length
  const total = baseCount + appendedTurns.length
  if (total === 0) {
    return
  }
  const tailIndex = total - 1
  const current = mutableOverlayTurn(overlay, tailIndex)
  if (!current) {
    return
  }
  if (current.contentlessFailedAttempt) {
    current.contentlessFailedAttempt = undefined
    return
  }
  const step = current.assistants.at(-1)
  if (!step?.failedAttempt) {
    return
  }
  current.assistants.pop()
  addedRecordIds.delete(step.recordId)
  current.finalized = undefined
  if (current.user === null && current.assistants.length === 0) {
    current.dropped = true
    // An assistant-only turn that lost its only steps must not remain as an empty turn.
    if (tailIndex >= baseCount) {
      appendedTurns.pop()
    }
  }
}

export function recordTranscriptStep(
  overlay: TranscriptReadOverlay,
  step: DecodedAntigravityStep
): void {
  const { base, appendedTurns, addedRecordIds } = overlay
  const baseCount = base.rawTurns.length
  const existing = addedRecordIds.get(step.recordId) ?? base.seenRecordIds.get(step.recordId)
  if (existing) {
    const turn = mutableOverlayTurn(overlay, existing.turnIndex)
    if (turn && existing.assistantIndex === undefined && step.role === 'user') {
      turn.user = step
      turn.finalized = undefined
    } else if (turn && existing.assistantIndex !== undefined && step.role === 'assistant') {
      const prev = turn.assistants[existing.assistantIndex]
      turn.assistants[existing.assistantIndex] = prev?.afterSystemMessage
        ? { ...step, afterSystemMessage: true }
        : step
      turn.contentlessFailedAttempt = undefined
      turn.finalized = undefined
    }
    return
  }
  if (step.role === 'user') {
    addedRecordIds.set(step.recordId, { turnIndex: baseCount + appendedTurns.length })
    appendedTurns.push({ user: step, assistants: [] })
    return
  }
  const total = baseCount + appendedTurns.length
  const turnIndex = total === 0 ? 0 : total - 1
  const current =
    (total === 0 ? undefined : mutableOverlayTurn(overlay, turnIndex)) ??
    (() => {
      const created: RawTurn = { user: null, assistants: [] }
      appendedTurns.push(created)
      return created
    })()
  addedRecordIds.set(step.recordId, { turnIndex, assistantIndex: current.assistants.length })
  current.assistants.push(current.sawSystemMessage ? { ...step, afterSystemMessage: true } : step)
  current.contentlessFailedAttempt = undefined
  current.finalized = undefined
}

export function commitTranscriptOverlay(overlay: TranscriptReadOverlay): TranscriptReadState {
  const { base, patchedTurns, appendedTurns, addedRecordIds } = overlay
  if (base.rawTurns.length === 0) {
    base.rawTurns = appendedTurns
    base.seenRecordIds = addedRecordIds
  } else {
    for (const [i, turn] of patchedTurns) {
      base.rawTurns[i] = turn
    }
    for (const turn of appendedTurns) {
      base.rawTurns.push(turn)
    }
    for (const [id, loc] of addedRecordIds) {
      base.seenRecordIds.set(id, loc)
    }
  }
  base.retainedBytes = overlay.retainedBytes
  base.heapBytes = overlay.heapBytes
  base.rawBytes = overlay.rawBytes
  base.rawLines = overlay.rawLines
  return base
}

export function materializeTranscriptTurns(
  overlay: TranscriptReadOverlay
): AntigravityTranscriptTurn[] {
  const { base, patchedTurns, appendedTurns } = overlay
  const baseCount = base.rawTurns.length
  const turns: AntigravityTranscriptTurn[] = []
  for (let i = 0; i < baseCount + appendedTurns.length; i++) {
    const turn =
      i < baseCount ? (patchedTurns.get(i) ?? base.rawTurns[i]!) : appendedTurns[i - baseCount]!
    // Orca journals `/compact` as a command turn excluded from journal turns; drop matching transcript steps so they cannot shift alignment.
    if (turn.dropped || turn.user?.fullText === '/compact') {
      continue
    }
    if (!turn.finalized) {
      const join = (pick: (e: DecodedAntigravityStep) => string) =>
        normalizeAntigravityText(turn.assistants.map(pick).filter(Boolean).join('\n'))
      const fullAssist = join((e) => e.fullText)
      const boundedAssist = join((e) => e.boundedText)
      turn.finalized = {
        user: turn.user,
        assistants: [...turn.assistants],
        hasAssistText: fullAssist.length > 0 || boundedAssist.length > 0,
        fullAssistDigest: fullAssist.length > 0 ? digestAntigravityText(fullAssist) : null,
        boundedAssistDigest: boundedAssist.length > 0 ? digestAntigravityText(boundedAssist) : null
      }
    }
    // Detach the returned turn and assistants array so callers cannot mutate cached state.
    turns.push({ ...turn.finalized, assistants: [...turn.finalized.assistants] })
  }
  return turns
}
