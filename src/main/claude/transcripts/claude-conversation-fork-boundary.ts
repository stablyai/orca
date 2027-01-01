import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { AgentConversationNotCopiedError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { isLocalCommandCaveatRow } from './claude-local-command-caveat'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import {
  claudeRecord,
  claudeToolUses,
  claudeToolResults,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { claudeMessageWithoutSyntheticText } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

export type ClaudeForkCheckpoint = NonNullable<
  Parameters<NonNullable<StructuredAgentSessionAdapter['copyConversation']>>[0]['checkpoint']
>

export function isClaudeConversationEntry(
  row: Record<string, unknown>
): row is Record<string, unknown> & { uuid: string } {
  return (
    typeof row.uuid === 'string' &&
    row.isSidechain !== true &&
    row.parent_tool_use_id == null &&
    (row.type === 'user' ||
      row.type === 'assistant' ||
      row.type === 'attachment' ||
      (row.type === 'system' && typeof row.parentUuid === 'string'))
  )
}

type TranscriptRow = Record<string, unknown>

function savedContextMissing(): AgentConversationNotCopiedError {
  return new AgentConversationNotCopiedError(
    'Claude could not find the saved context for this response. Open the source chat and try again.',
    'savedConversationMissing'
  )
}

/** The rows that lead up to the checkpoint, or to the newest row, oldest first. */
function conversationRows(
  entries: SessionStoreEntry[],
  checkpoint?: ClaudeForkCheckpoint
): TranscriptRow[] {
  const byUuid = new Map<string, TranscriptRow>()
  let newest: TranscriptRow | undefined
  for (const entry of entries) {
    const row = claudeRecord(entry)
    if (
      typeof row?.uuid === 'string' &&
      row.isSidechain !== true &&
      row.parent_tool_use_id == null
    ) {
      byUuid.set(row.uuid, row)
      if (isClaudeConversationEntry(row)) {
        newest = row
      }
    }
  }
  const rows: TranscriptRow[] = []
  let row = checkpoint?.beforeMessage ? byUuid.get(checkpoint.beforeMessage.uuid) : newest
  while (row) {
    rows.push(row)
    byUuid.delete(String(row.uuid))
    const parent = typeof row.parentUuid === 'string' ? row.parentUuid : row.logicalParentUuid
    row = typeof parent === 'string' ? byUuid.get(parent) : undefined
  }
  return rows.toReversed()
}

/** Whether the row at `end` hands a background task's results to a caller in the turn before it. */
function hasCallerResults(rows: readonly TranscriptRow[], end: number): boolean {
  const boundary = rows[end]
  if (!boundary) {
    return false
  }
  const envelope = readClaudeMessageEnvelope({ ...boundary, session_id: boundary.sessionId })
  if (
    !envelope ||
    !claudeTranscriptPrompt(boundary, envelope, String(boundary.sessionId)).internalTurnStart
  ) {
    return false
  }
  const calls = new Set<string>()
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (isClaudeTranscriptRootPrompt(row)) {
      break
    }
    const caller = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (caller?.role === 'assistant') {
      for (const tool of claudeToolUses(caller)) {
        calls.add(tool.id)
      }
    }
  }
  return claudeToolResults(envelope).some((result) => calls.has(result.toolUseId))
}

function lastRowBeforeMessage(rows: readonly TranscriptRow[], uuid: string): TranscriptRow {
  let next = rows.findIndex((row) => row.uuid === uuid)
  if (hasCallerResults(rows, next)) {
    return rows[next]!
  }
  while (next > 0 && isLocalCommandCaveatRow(rows[next - 1]!)) {
    next -= 1
  }
  if (next <= 0) {
    throw savedContextMissing()
  }
  return rows[next - 1]!
}

/** The chat names a response by its row, or by one content block of its message. */
function findResponseRow(rows: readonly TranscriptRow[], id: string | undefined): number {
  // Claude Code writes one row per content block; builds before `apiBlockIndex` imply it by order.
  const blockPositions = new Map<string, number>()
  return rows.findIndex((row) => {
    if (row.uuid === id) {
      return true
    }
    const message = claudeRecord(row.message)
    if (typeof message?.id !== 'string') {
      return false
    }
    const position = blockPositions.get(message.id) ?? 0
    blockPositions.set(message.id, position + 1)
    const index = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : position
    return claudeSourceBlockId(message.id, index) === id
  })
}

function isUserAttachment(row: TranscriptRow): boolean {
  return (
    row.type === 'attachment' &&
    decodeClaudeTranscriptLine(JSON.stringify(row), String(row.uuid))?.role === 'user'
  )
}

/** Whether Claude stopped by itself: its last real message ends the turn, or the turn was timed. */
function isFinishedTurn(rows: readonly TranscriptRow[]): boolean {
  const last = rows.findLast((row) => {
    if (row.type === 'assistant') {
      return claudeMessageWithoutSyntheticText(row) !== null
    }
    return row.type === 'user' ? !isLocalCommandCaveatRow(row) : isUserAttachment(row)
  })
  const reply = last ? claudeMessageWithoutSyntheticText(last) : null
  const message = claudeRecord(reply?.message)
  const stopped =
    reply?.type === 'assistant' &&
    ['end_turn', 'max_tokens', 'stop_sequence', 'refusal'].includes(String(message?.stop_reason)) &&
    (!Array.isArray(message?.content) ||
      !message.content.some((part) => claudeRecord(part)?.type === 'tool_use'))
  return stopped || rows.some((row) => row.type === 'system' && row.subtype === 'turn_duration')
}

/** Full native traversal belongs in the worker, independently of catch-up's suffix budget. */
export function claudeConversationForkBoundary(
  entries: SessionStoreEntry[],
  checkpoint: ClaudeForkCheckpoint
): string {
  const rows = conversationRows(entries, checkpoint)
  if (checkpoint.beforeMessage) {
    return String(lastRowBeforeMessage(rows, checkpoint.beforeMessage.uuid).uuid)
  }
  const selected = findResponseRow(rows, checkpoint.throughMessage?.uuid)
  const opener = checkpoint.rootMessage
    ? rows.findIndex(
        (row) => row.uuid === checkpoint.rootMessage?.uuid && isClaudeTranscriptRootPrompt(row)
      )
    : -1
  if (selected === -1 && (opener === -1 || !checkpoint.settled)) {
    throw savedContextMissing()
  }
  const start = opener !== -1 ? opener : selected
  if (selected !== -1 && selected < start) {
    throw savedContextMissing()
  }
  const next = rows.findIndex((row, index) => index > start && isClaudeTranscriptRootPrompt(row))
  // Import settles caller-owned results before the hidden task boundary.
  const turn = rows.slice(
    start,
    next === -1 ? undefined : next + (hasCallerResults(rows, next) ? 1 : 0)
  )
  if (!checkpoint.settled && next === -1 && !isFinishedTurn(turn)) {
    throw new AgentConversationNotCopiedError(
      "Claude hasn't finished this response yet. Wait for it to finish, then try again.",
      'turnActive'
    )
  }
  const endpoint = turn.findLast((row) =>
    row.type === 'assistant' || row.type === 'user'
      ? !isLocalCommandCaveatRow(row)
      : isUserAttachment(row)
  )
  if (typeof endpoint?.uuid !== 'string') {
    throw savedContextMissing()
  }
  return endpoint.uuid
}

/** Latest main-chain entry with no unpaired in-flight tool_use, safe for live worker forks. */
export function claudeCurrentTipForkEntryId(entries: SessionStoreEntry[]): string | undefined {
  const rows = conversationRows(entries)
  const openToolUseIds = new Set<string>()
  let lastBalancedUuid: string | undefined
  for (const row of rows) {
    if (typeof row.uuid !== 'string') {
      continue
    }
    if (row.type === 'user' && isLocalCommandCaveatRow(row)) {
      continue
    }
    if (row.type !== 'assistant' && row.type !== 'user' && !isUserAttachment(row)) {
      continue
    }
    const envelope = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (row.type === 'assistant') {
      if (envelope?.role === 'assistant') {
        for (const tool of claudeToolUses(envelope)) {
          openToolUseIds.add(tool.id)
        }
      }
    } else if (envelope) {
      for (const result of claudeToolResults(envelope)) {
        openToolUseIds.delete(result.toolUseId)
      }
    }
    if (openToolUseIds.size === 0) {
      lastBalancedUuid = row.uuid
    }
  }
  return lastBalancedUuid
}
