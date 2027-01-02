// Non-mutating turn overlay and finalization for incremental Antigravity transcript reads.

import {
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityAssistantText,
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

type RawTurn = {
  user: DecodedAntigravityStep | null
  assistants: DecodedAntigravityStep[]
  sawSystemMessage?: true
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
  /** The latest model step, if it failed: a discard that comes next means this one. */
  failedStep?: DecodedAntigravityStep
}

/** Delta over `base` so failed or unterminated reads leave a cached checkpoint untouched. */
export type TranscriptReadOverlay = TranscriptCounters & {
  base: TranscriptReadState
  patchedTurns: Map<number, RawTurn>
  appendedTurns: RawTurn[]
  addedRecordIds: Map<string, SeenLoc>
  failedStep?: DecodedAntigravityStep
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
      ...(orig.sawSystemMessage ? { sawSystemMessage: true as const } : {})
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

/** Marks the step instead of removing it, so the places of later steps stay valid. */
export function recordTranscriptDiscard(overlay: TranscriptReadOverlay): void {
  const { failedStep } = overlay
  overlay.failedStep = undefined
  if (failedStep) {
    recordTranscriptStep(overlay, { ...failedStep, discarded: true })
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
  base.failedStep = overlay.failedStep
  return base
}

function assistantText(steps: readonly DecodedAntigravityStep[]): AntigravityAssistantText {
  const join = (pick: (e: DecodedAntigravityStep) => string) =>
    normalizeAntigravityText(steps.map(pick).filter(Boolean).join('\n'))
  const fullAssist = join((e) => e.fullText)
  const boundedAssist = join((e) => e.boundedText)
  return {
    hasAssistText: fullAssist.length > 0 || boundedAssist.length > 0,
    fullAssistDigest: fullAssist.length > 0 ? digestAntigravityText(fullAssist) : null,
    boundedAssistDigest: boundedAssist.length > 0 ? digestAntigravityText(boundedAssist) : null
  }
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
      const kept = turn.assistants.filter((step) => !step.discarded)
      const lastReply = turn.assistants.findLastIndex((step) => !step.discarded && step.fullText)
      const replaced = turn.assistants.filter((step, index) => step.discarded && index < lastReply)
      turn.finalized = {
        user: turn.user,
        assistants: kept,
        ...assistantText(turn.assistants),
        ...(kept.length < turn.assistants.length
          ? { discards: { steps: replaced, keptText: assistantText(kept) } }
          : {})
      }
    }
    if (!turn.user && turn.finalized.discards && turn.finalized.assistants.length === 0) {
      continue
    }
    // Detach the returned turn and assistants array so callers cannot mutate cached state.
    turns.push({ ...turn.finalized, assistants: [...turn.finalized.assistants] })
  }
  return turns
}

/** The turns as chats saved before image-only prompts were read hold them: their replies joined the turn before. */
export function foldImageOnlyTranscriptTurns(
  turns: readonly AntigravityTranscriptTurn[]
): AntigravityTranscriptTurn[] {
  const folded: AntigravityTranscriptTurn[] = []
  const joined = new Set<AntigravityTranscriptTurn>()
  for (const turn of turns) {
    const imageOnly = turn.user?.fullText === ''
    const previous = folded.at(-1)
    if (imageOnly && previous) {
      previous.assistants.push(...turn.assistants)
      joined.add(previous)
    } else if (!imageOnly || turn.assistants.length > 0) {
      folded.push({
        ...turn,
        user: imageOnly ? null : turn.user,
        assistants: [...turn.assistants]
      })
    }
  }
  joined.forEach((turn) => Object.assign(turn, assistantText(turn.assistants)))
  return folded
}
