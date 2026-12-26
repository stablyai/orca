import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentConversationKind
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import type {
  JournalAgentReadIssue,
  JournalItemPosition
} from '../../native-chat/agent-session-journal/history/journal-domain-agent-read'
import type {
  CompressedTranscriptOlderBoundary,
  WorkerTranscriptOlderBoundary
} from '../orchestration/workers/transcripts/worker-transcript-local-read-types'
import {
  decodeVersionedJsonCursor,
  encodeVersionedJsonCursor
} from '../opaque-cursors/versioned-json-cursor'

const AGENT_READ_CURSOR_PREFIX = 'oar1_'
const AGENT_READ_CURSOR_MAX_LENGTH = 2_048
const MAX_FIELD_CHARS = 512

/** Where a terminal agent's next older page ends. */
export type TerminalAgentReadPosition =
  | (WorkerTranscriptOlderBoundary & { sourceFingerprint: string })
  | CompressedTranscriptOlderBoundary

/** Where a chat's next older page starts, in the snapshot of the newer page. */
export type ChatAgentReadPosition = JournalAgentReadIssue & {
  /** The running session behind the Orca session ID. */
  sessionId: string
  /** The public epoch; `/compact` or a non-local rewind changes it. */
  epoch: string
  /** The oldest item the newer page consumed; its ordinal names the item. */
  anchor: JournalItemPosition
}

type CursorOwner = { v: 1; o: string; k: AgentConversationKind }
type ChatCursorPayload = CursorOwner & {
  k: 'chat'
  s: string
  e: string
  h: number
  n: number
  a: [number, number, number]
}
type TerminalCursorPayload = CursorOwner & {
  k: 'terminal'
  p: number
  r?: 1
  e?: number
  f: string
  c: string
  s: number
  m: number
}
/** `p` is a decompressed offset and `f` the archive version's digest. */
type CompressedTerminalCursorPayload = CursorOwner & { k: 'terminal'; z: 1; p: number; f: string }

const PLAIN_TERMINAL_CURSOR_FIELDS = ['r', 'e', 'c', 's', 'm'] as const

export function encodeTerminalAgentReadCursor(
  orcaSessionId: string,
  position: TerminalAgentReadPosition
): string {
  if ('compressed' in position) {
    const compressed: CompressedTerminalCursorPayload = {
      v: 1,
      o: orcaSessionId,
      k: 'terminal',
      z: 1,
      p: position.offset,
      f: position.version
    }
    return encodeCursor(compressed)
  }
  const payload: TerminalCursorPayload = {
    v: 1,
    o: orcaSessionId,
    k: 'terminal',
    p: position.offset,
    ...(position.insideRecord ? { r: 1 as const } : {}),
    ...(position.recordEnd !== undefined ? { e: position.recordEnd } : {}),
    f: position.sourceFingerprint,
    c: position.boundaryCheckpoint,
    s: position.sourceSize,
    m: position.sourceMtimeMs
  }
  return encodeCursor(payload)
}

export function decodeTerminalAgentReadCursor(
  cursor: string,
  orcaSessionId: string
): TerminalAgentReadPosition {
  const payload = decodeOwnedPayload(cursor, orcaSessionId, 'terminal')
  if (payload.z !== undefined) {
    return decodeCompressedTerminalPayload(payload, orcaSessionId)
  }
  if (
    !isPositiveSafeInteger(payload.p) ||
    (payload.r !== undefined && payload.r !== 1) ||
    !isBoundedString(payload.f) ||
    !isBoundedString(payload.c) ||
    !isCount(payload.s) ||
    payload.s < payload.p ||
    !isCount(payload.m) ||
    (payload.e !== undefined &&
      (payload.r !== 1 || !isCount(payload.e) || payload.e <= payload.p || payload.e >= payload.s))
  ) {
    throw invalidAgentReadCursor(orcaSessionId)
  }
  return {
    offset: payload.p,
    ...(payload.r === 1 ? { insideRecord: true } : {}),
    ...(payload.e !== undefined ? { recordEnd: payload.e } : {}),
    sourceFingerprint: payload.f,
    boundaryCheckpoint: payload.c,
    sourceSize: payload.s,
    sourceMtimeMs: payload.m
  }
}

/** Its offset is in decompressed text, so the archive's size doesn't bound it. */
function decodeCompressedTerminalPayload(
  payload: Record<string, unknown>,
  orcaSessionId: string
): CompressedTranscriptOlderBoundary {
  if (
    payload.z !== 1 ||
    !isPositiveSafeInteger(payload.p) ||
    !isBoundedString(payload.f) ||
    PLAIN_TERMINAL_CURSOR_FIELDS.some((field) => payload[field] !== undefined)
  ) {
    throw invalidAgentReadCursor(orcaSessionId)
  }
  return { compressed: true, offset: payload.p, version: payload.f }
}

export function encodeChatAgentReadCursor(
  orcaSessionId: string,
  position: ChatAgentReadPosition
): string {
  const { anchor } = position
  const payload: ChatCursorPayload = {
    v: 1,
    o: orcaSessionId,
    k: 'chat',
    s: position.sessionId,
    e: position.epoch,
    h: position.headSequence,
    n: position.maxOrdinal,
    a: [anchor.sequence, anchor.sequenceIndex, anchor.ordinal]
  }
  return encodeCursor(payload)
}

export function decodeChatAgentReadCursor(
  cursor: string,
  orcaSessionId: string
): ChatAgentReadPosition {
  const payload = decodeOwnedPayload(cursor, orcaSessionId, 'chat')
  const anchor = payload.a
  if (
    !isBoundedString(payload.s) ||
    !isBoundedString(payload.e) ||
    !isCount(payload.h) ||
    !isCount(payload.n) ||
    !Array.isArray(anchor) ||
    anchor.length !== 3 ||
    !anchor.every(isCount)
  ) {
    throw invalidAgentReadCursor(orcaSessionId)
  }
  const [sequence, sequenceIndex, ordinal] = anchor
  return {
    sessionId: payload.s,
    epoch: payload.e,
    headSequence: payload.h,
    maxOrdinal: payload.n,
    anchor: { sequence, sequenceIndex, ordinal }
  }
}

/** A cursor that no longer fits the agent's history; the caller starts over from the newest page. */
export function staleAgentReadCursor(orcaSessionId: string): AgentConversationRefusal {
  return new AgentConversationRefusal(
    CODES.cursorStale,
    `Agent ${orcaSessionId}'s history changed since this cursor was issued, so Orca can't continue from it without skipping entries. Read it again without --cursor.`
  )
}

function invalidAgentReadCursor(orcaSessionId: string): AgentConversationRefusal {
  return new AgentConversationRefusal(
    CODES.cursorInvalid,
    `That --cursor isn't one Orca issued for agent ${orcaSessionId}. Read the agent without --cursor and use the cursor its output prints.`
  )
}

function encodeCursor(payload: CursorOwner): string {
  return encodeVersionedJsonCursor(AGENT_READ_CURSOR_PREFIX, payload)
}

function decodeOwnedPayload(
  cursor: string,
  orcaSessionId: string,
  kind: AgentConversationKind
): Record<string, unknown> {
  const parsed = decodeVersionedJsonCursor(
    cursor,
    AGENT_READ_CURSOR_PREFIX,
    AGENT_READ_CURSOR_MAX_LENGTH
  )
  if (!isRecord(parsed) || parsed.v !== 1 || parsed.o !== orcaSessionId || parsed.k !== kind) {
    throw invalidAgentReadCursor(orcaSessionId)
  }
  return parsed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_FIELD_CHARS
}
