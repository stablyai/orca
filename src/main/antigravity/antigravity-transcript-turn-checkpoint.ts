// Bounded incremental byte-offset checkpoint cache, anchor checks, and copy-on-write turn accumulator.

import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { BoundedMap } from '../../shared/collections/bounded-map'
import {
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import { formatAntigravityFileStamp } from './antigravity-transcript-source-discovery'
import type {
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

const ANCHOR_BYTES = 4096
const MAX_CACHED_CHECKPOINTS = 128
const MAX_CHECKPOINT_CACHE_BYTES = 64 * 1024 * 1024
const MAX_SINGLE_CHECKPOINT_BYTES = 32 * 1024 * 1024

type SeenStepLocation = { readonly turnIndex: number; readonly assistantIndex?: number }

type TranscriptTurnEntry = {
  readonly user: DecodedAntigravityStep | null
  readonly assistants: DecodedAntigravityStep[]
  readonly finalized: AntigravityTranscriptTurn | null
}

type TranscriptTurnSnapshot = {
  readonly turns: readonly TranscriptTurnEntry[]
  readonly seenRecordIds: ReadonlyMap<string, SeenStepLocation>
  readonly retainedBytes: number
  readonly textBytes: number
  readonly rawBytes: number
  readonly rawLines: number
}

export type TranscriptStreamState = {
  acc: TurnAccumulator
  committedByteOffset: number
  snapshot: TranscriptTurnSnapshot | null
}

export type TranscriptTurnCheckpoint = TranscriptTurnSnapshot & {
  readonly physicalFileId: string | null
  readonly lastSeenSize: number
  readonly lastSeenStamp: string
  readonly resumeByteOffset: number
  readonly headAnchor: Buffer
  readonly tailAnchor: Buffer
  readonly estimatedHeapBytes: number
}

export type TurnAccumulator = {
  turns: TranscriptTurnEntry[]
  seenRecordIds: Map<string, SeenStepLocation>
  ownedAssistantTurns: Set<number>
  retainedBytes: number
  textBytes: number
  rawBytes: number
  rawLines: number
}

const turnCheckpoints = new BoundedMap<string, TranscriptTurnCheckpoint>({
  maxEntries: MAX_CACHED_CHECKPOINTS,
  maxBytes: MAX_CHECKPOINT_CACHE_BYTES,
  maxEntryBytes: MAX_SINGLE_CHECKPOINT_BYTES,
  sizeOf: (entry) => entry.estimatedHeapBytes
})

export function deleteTurnCheckpoint(filePath: string): void {
  turnCheckpoints.delete(filePath)
}

export function createTranscriptStreamState(
  checkpoint: TranscriptTurnCheckpoint | null
): TranscriptStreamState {
  return {
    acc: {
      turns: checkpoint ? [...checkpoint.turns] : [],
      seenRecordIds: new Map(checkpoint?.seenRecordIds),
      ownedAssistantTurns: new Set(),
      retainedBytes: checkpoint?.retainedBytes ?? 0,
      textBytes: checkpoint?.textBytes ?? 0,
      rawBytes: checkpoint?.rawBytes ?? 0,
      rawLines: checkpoint?.rawLines ?? 0
    },
    committedByteOffset: checkpoint?.resumeByteOffset ?? 0,
    snapshot: null
  }
}

function finalizeTurn(
  user: DecodedAntigravityStep | null,
  assistants: readonly DecodedAntigravityStep[]
): AntigravityTranscriptTurn {
  const joinText = (pick: (entry: DecodedAntigravityStep) => string) =>
    normalizeAntigravityText(assistants.map(pick).filter(Boolean).join('\n'))
  const full = joinText((e) => e.fullText)
  const bounded = joinText((e) => e.boundedText)
  return {
    user,
    assistants: [...assistants],
    hasAssistText: full.length > 0 || bounded.length > 0,
    fullAssistDigest: full.length > 0 ? digestAntigravityText(full) : null,
    boundedAssistDigest: bounded.length > 0 ? digestAntigravityText(bounded) : null
  }
}

function stepTextBytes(step: DecodedAntigravityStep): number {
  return (
    Buffer.byteLength(step.fullText, 'utf8') +
    (step.altFullText ? Buffer.byteLength(step.altFullText, 'utf8') : 0)
  )
}

function ownTurnAssistants(acc: TurnAccumulator, turnIndex: number): DecodedAntigravityStep[] {
  const turn = acc.turns[turnIndex]!
  const assistants = acc.ownedAssistantTurns.has(turnIndex) ? turn.assistants : [...turn.assistants]
  acc.ownedAssistantTurns.add(turnIndex)
  if (turn.assistants !== assistants || turn.finalized !== null) {
    acc.turns[turnIndex] = { user: turn.user, assistants, finalized: null }
  }
  return assistants
}

export function recordTranscriptStep(acc: TurnAccumulator, step: DecodedAntigravityStep): void {
  const existing = acc.seenRecordIds.get(step.recordId)
  if (existing) {
    const turn = acc.turns[existing.turnIndex]
    if (!turn) {
      return
    }
    if (existing.assistantIndex === undefined && step.role === 'user') {
      acc.textBytes += stepTextBytes(step) - (turn.user ? stepTextBytes(turn.user) : 0)
      acc.turns[existing.turnIndex] = { user: step, assistants: turn.assistants, finalized: null }
    } else if (existing.assistantIndex !== undefined && step.role === 'assistant') {
      const previous = turn.assistants[existing.assistantIndex]
      if (!previous) {
        return
      }
      acc.textBytes += stepTextBytes(step) - stepTextBytes(previous)
      ownTurnAssistants(acc, existing.turnIndex)[existing.assistantIndex] = step
    }
    return
  }
  acc.textBytes += Buffer.byteLength(step.recordId, 'utf8') + stepTextBytes(step)
  if (step.role === 'user') {
    acc.seenRecordIds.set(step.recordId, { turnIndex: acc.turns.length })
    acc.turns.push({ user: step, assistants: [], finalized: null })
    return
  }
  const lastIndex = acc.turns.length - 1
  if (lastIndex < 0) {
    acc.seenRecordIds.set(step.recordId, { turnIndex: 0, assistantIndex: 0 })
    acc.ownedAssistantTurns.add(0)
    acc.turns.push({ user: null, assistants: [step], finalized: null })
    return
  }
  const assistantIndex = acc.turns[lastIndex]!.assistants.length
  acc.seenRecordIds.set(step.recordId, { turnIndex: lastIndex, assistantIndex })
  ownTurnAssistants(acc, lastIndex).push(step)
}

export function snapshotTurnAccumulator(acc: TurnAccumulator): TranscriptTurnSnapshot {
  acc.ownedAssistantTurns.clear()
  return {
    turns: acc.turns.map((turn) =>
      turn.finalized ? turn : { ...turn, finalized: finalizeTurn(turn.user, turn.assistants) }
    ),
    seenRecordIds: new Map(acc.seenRecordIds),
    retainedBytes: acc.retainedBytes,
    textBytes: acc.textBytes,
    rawBytes: acc.rawBytes,
    rawLines: acc.rawLines
  }
}

export function materializeVisibleTurns(
  turns: readonly TranscriptTurnEntry[]
): AntigravityTranscriptTurn[] {
  const visible: AntigravityTranscriptTurn[] = []
  for (const turn of turns) {
    // Orca journals `/compact` as a command turn excluded from journal turns; drop matching transcript steps so they cannot shift alignment.
    if (turn.user?.fullText !== '/compact') {
      visible.push(
        turn.finalized
          ? { ...turn.finalized, assistants: [...turn.finalized.assistants] }
          : finalizeTurn(turn.user, turn.assistants)
      )
    }
  }
  return visible
}

async function readExactBytes(
  handle: FileHandle,
  length: number,
  offset: number
): Promise<Buffer | null> {
  const buffer = Buffer.allocUnsafe(length)
  for (let filled = 0; filled < length;) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
    if (bytesRead === 0) {
      return null
    }
    filled += bytesRead
  }
  return buffer
}

function physicalFileId(st: Stats): string | null {
  return st.ino === 0 ? null : `${st.dev}:${st.ino}`
}

async function validateCachedCheckpoint(
  handle: FileHandle,
  cached: TranscriptTurnCheckpoint,
  st: Stats,
  stamp: string
): Promise<boolean> {
  const currentFileId = physicalFileId(st)
  // Equal-size in-place rewrites between anchors invalidate the stamp without growing size.
  if (
    cached.resumeByteOffset <= 0 ||
    (cached.physicalFileId !== null &&
      currentFileId !== null &&
      currentFileId !== cached.physicalFileId) ||
    st.size < cached.resumeByteOffset ||
    st.size < cached.lastSeenSize ||
    (st.size === cached.lastSeenSize && stamp !== cached.lastSeenStamp)
  ) {
    return false
  }
  const head = await readExactBytes(handle, cached.headAnchor.byteLength, 0)
  if (!head || Buffer.compare(head, cached.headAnchor) !== 0) {
    return false
  }
  if (cached.tailAnchor === cached.headAnchor) {
    return true
  }
  const tail = await readExactBytes(
    handle,
    cached.tailAnchor.byteLength,
    cached.resumeByteOffset - cached.tailAnchor.byteLength
  )
  return Boolean(tail && Buffer.compare(tail, cached.tailAnchor) === 0)
}

export async function loadValidTurnCheckpoint(
  handle: FileHandle,
  filePath: string,
  st: Stats,
  stamp: string
): Promise<TranscriptTurnCheckpoint | null> {
  const cached = turnCheckpoints.get(filePath)
  if (!cached) {
    return null
  }
  if (await validateCachedCheckpoint(handle, cached, st, stamp).catch(() => false)) {
    return cached
  }
  turnCheckpoints.delete(filePath)
  return null
}

export async function saveTurnCheckpoint(
  filePath: string,
  handle: FileHandle,
  validCached: TranscriptTurnCheckpoint | null,
  st: Stats,
  stamp: string,
  state: TranscriptStreamState
): Promise<void> {
  const resumeByteOffset = state.committedByteOffset
  if (resumeByteOffset <= 0) {
    return
  }
  const source = state.snapshot ?? snapshotTurnAccumulator(state.acc)
  const anchorLength = Math.min(ANCHOR_BYTES, resumeByteOffset)
  try {
    const headAnchor =
      validCached && validCached.headAnchor.byteLength === anchorLength
        ? validCached.headAnchor
        : await readExactBytes(handle, anchorLength, 0)
    if (!headAnchor) {
      return
    }
    const tailAnchor =
      resumeByteOffset <= ANCHOR_BYTES
        ? headAnchor
        : validCached &&
            validCached.resumeByteOffset === resumeByteOffset &&
            validCached.tailAnchor.byteLength === anchorLength
          ? validCached.tailAnchor
          : await readExactBytes(handle, anchorLength, resumeByteOffset - anchorLength)
    if (!tailAnchor) {
      return
    }
    const postStat = await handle.stat()
    if (formatAntigravityFileStamp(postStat) !== stamp) {
      return
    }
    turnCheckpoints.set(filePath, {
      ...source,
      physicalFileId: physicalFileId(st),
      lastSeenSize: st.size,
      lastSeenStamp: stamp,
      resumeByteOffset,
      headAnchor,
      tailAnchor,
      estimatedHeapBytes:
        source.retainedBytes +
        source.textBytes +
        source.seenRecordIds.size * 96 +
        headAnchor.byteLength +
        (tailAnchor === headAnchor ? 0 : tailAnchor.byteLength) +
        512
    })
  } catch {
    // Skip caching on transient anchor or stat I/O failure.
  }
}
