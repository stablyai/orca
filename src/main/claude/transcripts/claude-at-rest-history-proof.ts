import { isCompletedClaudeLocalCommand } from './claude-transcript-prompt'
import { isLocalCommandCaveatRow } from './claude-rewind-fork'
import type { AtRestHistoryFileProof } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import type { StructuredAgentSessionExternalHistoryAdvanceInput } from '../../native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh'
import { HISTORY_CATCH_UP_MAX_OPERATIONS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { JOURNAL_HISTORY_ITEMS_LIMIT } from '../../native-chat/agent-session-journal/history/journal-history-items'
import { claudeSourceBlockId } from '#shared/agent-session/journal/claude-source-block-id'
import {
  agentJournalItemKey,
  boundJournalKeyComponent
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  claudeRecord,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { ClaudeUsageLimits } from '../structured/journal/claude-usage-limits'
import { claudeEnvelopeStopHookFeedbackRow } from '../structured/journal/claude-stop-hook-feedback'
import { isModeledClaudeContent } from '../structured/launch/claude-structured-provider-fallback'
import { isClaudeTaskNotificationTurnStart } from '../structured/journal/claude-internal-message-content'
import { isClaudeDeliveredTurnStart } from './claude-delivered-message'
import { claudeTurnPromptUuid } from './claude-turn-prompt-uuid'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { readClaudeTranscriptTail, type ClaudeTranscriptTail } from './claude-transcript-tail'
import {
  isClaudeTranscriptErrorRow,
  isClaudeTranscriptFinalReply
} from './claude-transcript-turn-end'

// SendMessage can start a new exchange without a visible prompt or a fork boundary.
function isPeerDelivery(row: Record<string, unknown>): boolean {
  if (
    row.isMeta !== true ||
    row.isSynthetic === true ||
    row.isCompactSummary === true ||
    claudeRecord(row.origin)?.kind !== 'peer'
  ) {
    return false
  }
  const message = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
  return (
    message?.role === 'user' &&
    message.uuid.trim().length > 0 &&
    message.content.some((block) => {
      const part = claudeRecord(block)
      return part?.type === 'text' && typeof part.text === 'string' && /\S/.test(part.text)
    })
  )
}

// Mirror claude-transcript-import-plan.ts before retiring the child. Calls and results share keys.
function fitsPeerHistoryBudget(tail: ClaudeTranscriptTail, providerSessionId: string): boolean {
  // Bound key expansion even for repeated tools, allowing each call and its matching result.
  const operations = { user: 0, assistant: 0 }
  let maxKeys = tail.rows.length + 1
  for (const row of tail.rows) {
    if (row.type === 'user' || row.type === 'assistant') {
      const content = claudeRecord(row.message)?.content
      // Text and images share a message. Each tool or unmodeled part can emit its own row.
      let separate = 0
      let textOrImage = false
      if (Array.isArray(content)) {
        for (const part of content) {
          const type = claudeRecord(part)?.type
          if ((type === 'text' || type === 'image') && isModeledClaudeContent(part)) {
            textOrImage = true
          } else if (++separate >= HISTORY_CATCH_UP_MAX_OPERATIONS) {
            return false
          }
        }
      }
      const count = Math.max(1, separate + Number(textOrImage))
      operations[row.type] += count
      // Reserve the turn opener and a possible failure or previous turn close on a mixed prompt.
      const failure = Number(isClaudeTranscriptErrorRow(row))
      const close = Number(
        row.type === 'user' && textOrImage && separate > 0 && row.isMeta !== true
      )
      if (
        count + failure + close >= HISTORY_CATCH_UP_MAX_OPERATIONS ||
        operations[row.type] > JOURNAL_HISTORY_ITEMS_LIMIT
      ) {
        return false
      }
      const messageOnly = row.type === 'assistant' && textOrImage && count === 1
      maxKeys += (messageOnly ? 0 : count) + Number(typeof row.apiBlockIndex === 'number') + failure
    }
  }
  // A frame, its source block and each tool can have separate keys. Deduplicate only near the cap.
  if (maxKeys <= JOURNAL_HISTORY_ITEMS_LIMIT) {
    return true
  }
  const keys = new Set<string>()
  const limits = new ClaudeUsageLimits()
  // Import also writes turn, hook feedback, quota and fallback rows outside the transcript key set.
  let generated = 0
  let turnOpen = false
  for (const row of tail.rows) {
    if (
      (row.type === 'system' && row.subtype === 'turn_duration') ||
      isClaudeDeliveredTurnStart(row)
    ) {
      turnOpen = false
    } else if ((!turnOpen && row.type === 'assistant') || isClaudeTranscriptRootPrompt(row)) {
      generated++
      turnOpen = true
    }
    for (const key of claudeTranscriptItemKeys(row, providerSessionId)) {
      keys.add(key)
    }
    const message = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (message?.role === 'user' && claudeEnvelopeStopHookFeedbackRow(message)) {
      generated++
    } else if (message?.role === 'assistant') {
      if (isClaudeTranscriptErrorRow(row)) {
        const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
        if (limits.assistant(row, at > 0 ? at : Date.now())) {
          generated++
        }
      }
      keys.add(
        agentJournalItemKey({
          provider: 'claude',
          sessionId: providerSessionId,
          uuid: message.uuid
        })
      )
      generated += Number(!message.content.length)
      for (const block of message.content) {
        generated += Number(!isModeledClaudeContent(block))
      }
    }
    if (keys.size + generated > JOURNAL_HISTORY_ITEMS_LIMIT) {
      return false
    }
  }
  return true
}

function latestClaudeExchange(tail: ClaudeTranscriptTail) {
  // A late flush or a correction to the saved reply is not a new exchange.
  let rootPrompt: Record<string, unknown> | undefined
  let peerAt: number | undefined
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
      if (rootPrompt && !reply && !failed) {
        return undefined
      }
      failed = false
      peerAt = undefined
      rootPrompt = isClaudeTaskNotificationTurnStart(row) ? undefined : row
      text = undefined
      reply = undefined
    } else if (row.type === 'assistant') {
      failed = isClaudeTranscriptErrorRow(row)
      reply = isClaudeTranscriptFinalReply(row) ? row : undefined
      text = reply ?? (isClaudeTranscriptFinalReply(row, true) ? row : undefined)
    } else if (row.type === 'system' && row.subtype === 'turn_duration') {
      reply = text
      if (!reply) {
        peerAt = undefined
      }
    } else if (row.type === 'user') {
      // A delivery while a prompt is pending can share its reply. Keep checking that opener.
      if (((!rootPrompt && peerAt === undefined) || reply || failed) && isPeerDelivery(row)) {
        rootPrompt = undefined
        peerAt = i
      }
      failed = false
      text = undefined
      reply = undefined
    }
  }
  const prompt = peerAt === undefined ? rootPrompt : tail.rows[peerAt]
  return { prompt, reply, peerAt }
}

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

  const completed = latestClaudeExchange(tail)
  if (!completed) {
    return false
  }
  const { prompt, reply, peerAt } = completed
  if (!prompt || !reply || typeof prompt.uuid !== 'string') {
    return false
  }
  // An earlier delivery adds a turn row to the import even when a person's exchange came last.
  if (
    (peerAt !== undefined || tail.rows.some(isClaudeDeliveredTurnStart)) &&
    !fitsPeerHistoryBudget(tail, providerSessionId)
  ) {
    return false
  }
  const frameKey = (uuid: string) =>
    agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid })
  const promptKeys = claudeTranscriptItemKeys(prompt, providerSessionId)
  const hiddenPeer = peerAt !== undefined && !promptKeys.includes(frameKey(prompt.uuid))
  if (hiddenPeer) {
    promptKeys.push(frameKey(prompt.uuid))
  }
  const replyKeys = claudeTranscriptItemKeys(reply, providerSessionId)
  if (
    !promptKeys.length ||
    !replyKeys.length ||
    settlement.turns.some(
      (turn) =>
        turn.turnId === prompt.uuid ||
        promptKeys.includes(turn.itemId) ||
        (turn.userItemId && promptKeys.includes(turn.userItemId)) ||
        (hiddenPeer &&
          claudeTurnPromptUuid(input.record.sessionId, providerSessionId, turn.userItemId) ===
            prompt.uuid)
    )
  ) {
    return false
  }

  const keys = new Set([...promptKeys, ...replyKeys])
  // Hidden deliveries have no saved message. A prior assistant block can reveal a late write.
  if (peerAt !== undefined) {
    const settledTurns = new Set(settlement.turns.map((turn) => turn.turnId))
    const priorIds = new Set(tail.leafMessageId ? [tail.leafMessageId] : [])
    const blockPrefixes = new Set<string>()
    for (let i = 0; i < tail.rows.length; i++) {
      const frame = tail.rows[i]!
      if (frame.type !== 'assistant') {
        continue
      }
      const id = claudeRecord(frame.message)?.id
      if (i < peerAt) {
        if (typeof id === 'string') {
          priorIds.add(id)
        }
        continue
      }
      if (typeof frame.uuid !== 'string' || settledTurns.has(frame.uuid)) {
        return false
      }
      // A mixed thinking/text frame can be saved under both identities.
      keys.add(frameKey(frame.uuid))
      if (frame !== reply) {
        for (const key of claudeTranscriptItemKeys(frame, providerSessionId)) {
          keys.add(key)
        }
      }
      // Older files can omit indexes and blank blocks. Search by id only if it is new here.
      if (
        typeof frame.apiBlockIndex !== 'number' &&
        typeof id === 'string' &&
        id &&
        !priorIds.has(id)
      ) {
        const last = claudeSourceBlockId(id, Number.MAX_SAFE_INTEGER)
        if (boundJournalKeyComponent(last) !== last) {
          return false
        }
        blockPrefixes.add(frameKey(claudeSourceBlockId(id, 0)).slice(0, -1))
      }
      if (keys.size + blockPrefixes.size > JOURNAL_HISTORY_ITEMS_LIMIT) {
        return false
      }
    }
    const saved = await journal.reads.hasClaudeHistoryItems([...keys], [...blockPrefixes], signal)
    check()
    if (saved) {
      return false
    }
    // Only decoded prompts can adopt an older Orca submission whose acknowledgement was lost.
    if (hiddenPeer) {
      return true
    }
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
  if (peerAt !== undefined) {
    return true
  }
  const rows = await journal.reads.historyItems([...keys], { signal })
  check()
  return rows.length === keys.size && rows.every((row) => !row.removed && row.item === null)
}
