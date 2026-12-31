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
  systemMessages?: number
  finalized?: AntigravityTranscriptTurn
}
type SeenLoc = { turnIndex: number; assistantIndex?: number }

type TranscriptCounters = {
  failedStep?: { index: number; step: DecodedAntigravityStep }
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
    failedStep: state.failedStep,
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
      ...(orig.systemMessages ? { systemMessages: orig.systemMessages } : {})
    }
    patchedTurns.set(index, patched)
  }
  return patched
}

export function recordTranscriptSystemMessage(overlay: TranscriptReadOverlay): void {
  const total = overlay.base.rawTurns.length + overlay.appendedTurns.length
  const current = total === 0 ? undefined : mutableOverlayTurn(overlay, total - 1)
  if (current) {
    current.systemMessages = (current.systemMessages ?? 0) + 1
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
        ? { ...step, afterSystemMessage: prev.afterSystemMessage }
        : step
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
  current.assistants.push(
    current.systemMessages ? { ...step, afterSystemMessage: current.systemMessages } : step
  )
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
  base.failedStep = overlay.failedStep
  base.retainedBytes = overlay.retainedBytes
  base.heapBytes = overlay.heapBytes
  base.rawBytes = overlay.rawBytes
  base.rawLines = overlay.rawLines
  return base
}

/** An attempt stays an ordinary reply until a later one after the same wakeup replaces it. */
function splitReplacedAttempts(
  steps: readonly DecodedAntigravityStep[]
): Pick<AntigravityTranscriptTurn, 'assistants' | 'discarded'> {
  if (!steps.some((step) => step.discarded)) {
    return { assistants: [...steps] }
  }
  const assistants: DecodedAntigravityStep[] = []
  const discarded: NonNullable<AntigravityTranscriptTurn['discarded']> = []
  const laterReply = new Map<number | undefined, string>()
  for (const step of steps.toReversed()) {
    const replacedBy = step.discarded && laterReply.get(step.afterSystemMessage)
    if (replacedBy) {
      discarded.push({ ...step, replacedBy })
      continue
    }
    assistants.push(step)
    if (!step.discarded && step.fullText) {
      laterReply.set(step.afterSystemMessage, step.recordId)
    }
  }
  assistants.reverse()
  discarded.reverse()
  return { assistants, ...(discarded.length ? { discarded } : {}) }
}

function assistTextDigests(steps: readonly DecodedAntigravityStep[]): string[] {
  const texts = [steps.map((step) => step.fullText), steps.map((step) => step.boundedText)].map(
    (parts) => normalizeAntigravityText(parts.filter(Boolean).join('\n'))
  )
  return [...new Set(texts)].filter(Boolean).map(digestAntigravityText)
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
    if (turn.user?.fullText === '/compact') {
      continue
    }
    if (!turn.finalized) {
      const split = splitReplacedAttempts(turn.assistants)
      const assistDigests = assistTextDigests(split.assistants)
      turn.finalized = {
        user: turn.user,
        ...split,
        hasAssistText: assistDigests.length > 0,
        assistDigests: split.discarded
          ? [...assistDigests, ...assistTextDigests(turn.assistants)]
          : assistDigests
      }
    }
    // Detach the returned turn and assistants array so callers cannot mutate cached state.
    turns.push({
      ...turn.finalized,
      assistants: [...turn.finalized.assistants],
      ...(turn.finalized.discarded ? { discarded: [...turn.finalized.discarded] } : {})
    })
  }
  return turns
}
