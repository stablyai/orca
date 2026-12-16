// Non-mutating turn overlay and finalization for incremental Antigravity transcript reads.

import { extractString } from '../../shared/text/trimmed-string'
import {
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

type PlannerProgress = {
  recordId: string
  role: 'progress'
  finalReply: false
  afterSystemMessage?: true
}

type RawTurn = {
  user: DecodedAntigravityStep | null
  assistants: (DecodedAntigravityStep | PlannerProgress)[]
  sawSystemMessage?: true
  finalized?: AntigravityTranscriptTurn
}
type SeenLoc = { turnIndex: number; assistantIndex?: number }

type TranscriptCounters = {
  pendingSteps: Set<string>
  tailSettled: boolean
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
    pendingSteps: new Set(),
    tailSettled: false,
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
    pendingSteps: new Set(state.pendingSteps),
    tailSettled: state.tailSettled,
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

export function recordTranscriptStep(
  overlay: TranscriptReadOverlay,
  step: DecodedAntigravityStep | PlannerProgress
): void {
  const { base, appendedTurns, addedRecordIds } = overlay
  const baseCount = base.rawTurns.length
  const existing = addedRecordIds.get(step.recordId) ?? base.seenRecordIds.get(step.recordId)
  if (existing) {
    const turn = mutableOverlayTurn(overlay, existing.turnIndex)
    if (turn && existing.assistantIndex === undefined && step.role === 'user') {
      turn.user = step
      turn.finalized = undefined
    } else if (turn && existing.assistantIndex !== undefined && step.role !== 'user') {
      const prev = turn.assistants[existing.assistantIndex]
      if (step.role === 'progress' && prev) {
        // Preserve previously decoded text when only planner status changes.
        turn.assistants[existing.assistantIndex] = { ...prev, finalReply: false }
      } else {
        turn.assistants[existing.assistantIndex] = prev?.afterSystemMessage
          ? { ...step, afterSystemMessage: true }
          : step
      }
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
  base.pendingSteps = overlay.pendingSteps
  base.tailSettled = overlay.tailSettled
  base.retainedBytes = overlay.retainedBytes
  base.heapBytes = overlay.heapBytes
  base.rawBytes = overlay.rawBytes
  base.rawLines = overlay.rawLines
  return base
}

function materializeTranscriptTurns(overlay: TranscriptReadOverlay): AntigravityTranscriptTurn[] {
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
      const assistants = turn.assistants.filter(
        (step): step is DecodedAntigravityStep => step.role !== 'progress'
      )
      const join = (pick: (e: DecodedAntigravityStep) => string) =>
        normalizeAntigravityText(assistants.map(pick).filter(Boolean).join('\n'))
      const fullAssist = join((e) => e.fullText)
      const boundedAssist = join((e) => e.boundedText)
      turn.finalized = {
        user: turn.user,
        assistants,
        finalReply: turn.assistants.at(-1)?.finalReply === true,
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

export function observeProgress(
  overlay: TranscriptReadOverlay,
  record: Record<string, unknown>,
  role?: string
): boolean {
  const { step_index: index, status, tool_calls: calls } = record
  const key = typeof index === 'number' || typeof index === 'string' ? String(index) : null
  const pending = status === 'RUNNING'
  const before = overlay.pendingSteps.size
  if (pending && key !== null) {
    overlay.pendingSteps.add(key)
  } else if (status !== undefined && key !== null) {
    overlay.pendingSteps.delete(key)
  }
  overlay.heapBytes += (overlay.pendingSteps.size - before) * (160 + 2 * (key?.length ?? 0))
  const tools = Array.isArray(calls) && calls.length > 0
  if (
    !role &&
    key !== null &&
    extractString(record.type) === 'PLANNER_RESPONSE' &&
    extractString(record.source) === 'MODEL' &&
    overlay.base.rawTurns.length + overlay.appendedTurns.length > 0
  ) {
    // Reserve its logical slot for replays and replacements without importing an empty message.
    overlay.heapBytes += 256 + 2 * key.length
    recordTranscriptStep(overlay, { recordId: `step:${key}`, role: 'progress', finalReply: false })
  }
  const finalReply = role === 'assistant' && status === 'DONE' && !tools
  if (
    role ||
    pending ||
    tools ||
    record.type === 'PLANNER_RESPONSE' ||
    record.type === 'SYSTEM_MESSAGE'
  ) {
    overlay.tailSettled = finalReply && !overlay.pendingSteps.size
  }
  return finalReply
}

export function transcriptResult(overlay: TranscriptReadOverlay) {
  return {
    ok: true as const,
    turns: materializeTranscriptTurns(overlay),
    tailSettled: overlay.tailSettled
  }
}
