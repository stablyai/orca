import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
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
import { isClaudePeerMessageTurnStart } from '../structured/journal/claude-internal-message-content'
import { claudeMessageWithoutSyntheticText } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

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

/** Full native traversal belongs in the worker, independently of catch-up's suffix budget. */
export function claudeConversationForkBoundary(
  entries: SessionStoreEntry[],
  checkpoint: ClaudeForkCheckpoint
): string {
  const unavailable = (): never => {
    throw new AgentConversationCopyError(
      'Claude could not find the saved context for this response. Open the source chat and try again.'
    )
  }
  const byUuid = new Map<string, Record<string, unknown>>()
  let newest: Record<string, unknown> | undefined
  for (const entry of entries) {
    const row = claudeRecord(entry)
    if (
      typeof row?.uuid === 'string' &&
      row.isSidechain !== true &&
      row.parent_tool_use_id == null
    ) {
      byUuid.set(row.uuid, row)
      if (
        row.type === 'user' ||
        row.type === 'assistant' ||
        row.type === 'attachment' ||
        (row.type === 'system' && typeof row.parentUuid === 'string')
      ) {
        newest = row
      }
    }
  }
  const chain: Record<string, unknown>[] = []
  for (
    let row = checkpoint.beforeMessage ? byUuid.get(checkpoint.beforeMessage.uuid) : newest;
    row;
  ) {
    chain.push(row)
    byUuid.delete(String(row.uuid))
    const parent = typeof row.parentUuid === 'string' ? row.parentUuid : row.logicalParentUuid
    row = typeof parent === 'string' ? byUuid.get(parent) : undefined
  }
  chain.reverse()
  const boundaryHasCallerResults = (end: number): boolean => {
    const boundary = chain[end]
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
      const row = chain[index]!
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
  if (checkpoint.beforeMessage) {
    let next = chain.findIndex((row) => row.uuid === checkpoint.beforeMessage?.uuid)
    if (boundaryHasCallerResults(next)) {
      return String(chain[next]!.uuid)
    }
    while (next > 0 && isLocalCommandCaveatRow(chain[next - 1]!)) {
      next -= 1
    }
    return next > 0 ? String(chain[next - 1]!.uuid) : unavailable()
  }
  // Claude Code writes one row per content block; builds before `apiBlockIndex` imply it by order.
  const blockPositions = new Map<string, number>()
  const selected = chain.findIndex((row) => {
    if (row.uuid === checkpoint.throughMessage?.uuid) {
      return true
    }
    const message = claudeRecord(row.message)
    if (typeof message?.id !== 'string') {
      return false
    }
    const position = blockPositions.get(message.id) ?? 0
    blockPositions.set(message.id, position + 1)
    const index = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : position
    return claudeSourceBlockId(message.id, index) === checkpoint.throughMessage?.uuid
  })
  const opener = checkpoint.rootMessage
    ? chain.findIndex(
        (row) => row.uuid === checkpoint.rootMessage?.uuid && isClaudeTranscriptRootPrompt(row)
      )
    : -1
  if (selected === -1 && (opener === -1 || !checkpoint.settled)) {
    return unavailable()
  }
  const start = opener !== -1 ? opener : selected
  if (selected !== -1 && selected < start) {
    return unavailable()
  }
  const hasCompletionEvidence = (segment: Record<string, unknown>[]): boolean => {
    const completionRow = segment.findLast((row) => {
      if (row.type === 'assistant') {
        return claudeMessageWithoutSyntheticText(row) !== null
      }
      if (row.type === 'user') {
        return !isLocalCommandCaveatRow(row)
      }
      return (
        row.type === 'attachment' &&
        decodeClaudeTranscriptLine(JSON.stringify(row), String(row.uuid))?.role === 'user'
      )
    })
    const strippedCompletion = completionRow
      ? claudeMessageWithoutSyntheticText(completionRow)
      : null
    const message = claudeRecord(strippedCompletion?.message)
    const terminalStop =
      strippedCompletion?.type === 'assistant' &&
      ['end_turn', 'max_tokens', 'stop_sequence', 'refusal'].includes(
        String(message?.stop_reason)
      ) &&
      (!Array.isArray(message?.content) ||
        !message.content.some((part) => claudeRecord(part)?.type === 'tool_use'))
    return (
      terminalStop ||
      segment.some((row) => row.type === 'system' && row.subtype === 'turn_duration')
    )
  }
  const peerHasCompletionEvidence = (index: number): boolean => {
    const peerNext = chain.findIndex(
      (row, candidate) => candidate > index && isClaudeTranscriptRootPrompt(row)
    )
    return hasCompletionEvidence(chain.slice(index, peerNext === -1 ? undefined : peerNext))
  }
  const next = chain.findIndex(
    (row, index) =>
      index > start &&
      isClaudeTranscriptRootPrompt(row) &&
      !(
        isClaudePeerMessageTurnStart(row) &&
        (index < selected || (selected === -1 && peerHasCompletionEvidence(index)))
      )
  )
  // Import settles caller-owned results before the hidden task boundary.
  const end = next === -1 ? undefined : next + (boundaryHasCallerResults(next) ? 1 : 0)
  if (selected !== -1 && end !== undefined && selected >= end) {
    return unavailable()
  }
  const root = chain.slice(start, end)
  const endpoint = root.findLast((row) => {
    if (row.type === 'assistant' || row.type === 'user') {
      return !isLocalCommandCaveatRow(row)
    }
    return (
      row.type === 'attachment' &&
      decodeClaudeTranscriptLine(JSON.stringify(row), String(row.uuid))?.role === 'user'
    )
  })
  if (
    !checkpoint.settled &&
    (next === -1 || isClaudePeerMessageTurnStart(chain[next]!)) &&
    !hasCompletionEvidence(root)
  ) {
    throw new AgentConversationCopyError(
      "Claude hasn't finished this response yet. Wait for it to finish, then try again."
    )
  }
  return typeof endpoint?.uuid === 'string' ? endpoint.uuid : unavailable()
}
