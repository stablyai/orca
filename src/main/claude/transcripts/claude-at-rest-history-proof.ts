import { isCompletedClaudeLocalCommand } from './claude-transcript-prompt'
import { isLocalCommandCaveatRow } from './claude-rewind-fork'
import type { AtRestHistoryFileProof } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import type { StructuredAgentSessionExternalHistoryAdvanceInput } from '../../native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  isClaudePeerMessageTurnStart,
  isClaudeTaskNotificationTurnStart
} from '../structured/journal/claude-internal-message-content'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'
import {
  isClaudeTranscriptErrorRow,
  isClaudeTranscriptFinalReply
} from './claude-transcript-turn-end'

export async function proveClaudeExternalHistoryAdvance(
  input: StructuredAgentSessionExternalHistoryAdvanceInput & {
    signal: AbortSignal
    providerSessionId: string
    proof: AtRestHistoryFileProof
    leafUuid: string
    maxBytes: number
    maxRecords: number
    validateTail: (tail: ClaudeTranscriptTail) => boolean
  }
): Promise<boolean> {
  const { signal, providerSessionId, settlement, journal } = input
  const check = () => {
    signal.throwIfAborted()
    input.assertCurrent?.()
  }
  const tail = await readClaudeTranscriptTail({
    filePath: input.proof.transcriptPath,
    expectedFile: input.proof,
    leafUuid: input.leafUuid,
    maxBytes: input.maxBytes,
    maxRecords: input.maxRecords,
    strictSuffix: true,
    signal,
    check,
    requireLinearSession: providerSessionId
  })
  check()
  if (!tail || tail.rewound || !input.validateTail(tail)) {
    return false
  }

  // A late flush or a correction to the saved reply is not a new exchange.
  let prompt: Record<string, unknown> | undefined
  let reply: Record<string, unknown> | undefined
  let failed = false
  let text: Record<string, unknown> | undefined
  for (let i = 0; i < tail.rows.length; i++) {
    const row = tail.rows[i]!
    const command = isLocalCommandCaveatRow(row) ? i + 1 : i
    if (
      tail.rows[command] &&
      isCompletedClaudeLocalCommand(tail.rows[command]!, tail.rows[command + 1])
    ) {
      i = command + 1
      continue
    }
    if (isClaudeTranscriptRootPrompt(row)) {
      if (prompt && !reply && !failed && !isClaudePeerMessageTurnStart(row)) {
        return false
      }
      failed = false
      prompt = isClaudeTaskNotificationTurnStart(row) ? undefined : row
      text = undefined
      reply = undefined
    } else if (row.type === 'assistant') {
      failed = isClaudeTranscriptErrorRow(row)
      reply = isClaudeTranscriptFinalReply(row) ? row : undefined
      text = reply ?? (isClaudeTranscriptFinalReply(row, true) ? row : undefined)
    } else if (row.type === 'system' && row.subtype === 'turn_duration') {
      reply = text
    } else if (row.type === 'user') {
      failed = false
      text = undefined
      reply = undefined
    }
  }
  if (!prompt || !reply || typeof prompt.uuid !== 'string' || !prompt.uuid.trim()) {
    return false
  }
  const basePromptKeys = claudeTranscriptItemKeys(prompt, providerSessionId)
  const promptKeys = isClaudePeerMessageTurnStart(prompt)
    ? [
        ...new Set([
          ...basePromptKeys,
          agentJournalItemKey({
            provider: 'claude',
            sessionId: providerSessionId,
            uuid: prompt.uuid
          })
        ])
      ]
    : basePromptKeys
  const replyKeys = claudeTranscriptItemKeys(reply, providerSessionId)
  if (
    !promptKeys.length ||
    !replyKeys.length ||
    settlement.turns.some(
      (turn) =>
        turn.turnId === prompt.uuid ||
        promptKeys.includes(turn.itemId) ||
        (turn.userItemId && promptKeys.includes(turn.userItemId))
    )
  ) {
    return false
  }

  const aliases = await journal.reads.claudeHistoryPrompts(
    input.record.sessionId,
    [prompt.uuid],
    signal
  )
  check()
  if (aliases.length) {
    return false
  }
  const keys = [...new Set([...promptKeys, ...replyKeys])]
  const rows = await journal.reads.historyItems(keys, { signal })
  check()
  return rows.length === keys.length && rows.every((row) => !row.removed && row.item === null)
}
