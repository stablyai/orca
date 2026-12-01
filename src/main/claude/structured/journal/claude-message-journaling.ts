import { writeClaudeTerminalFailure } from './claude-terminal-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeBackgroundTaskRows } from '../../background-tasks/claude-background-task-rows'
import type { ClaudeToolOriginRegistry } from '../../subagents/claude-tool-origin-registry'
import {
  claudeRecord,
  claudeMessageBody,
  claudeMessageIdentity,
  claudeOutputEnvelope,
  claudeToolBody,
  claudeToolIdentity,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope,
  type ClaudeMessageEnvelope,
  type ClaudeToolUse
} from './claude-structured-item-translation'
import { claudeEnvelopeStopHookFeedbackRow } from './claude-stop-hook-feedback'
import { AGENT_SESSION_GOAL_CHECK_PRESENTATION } from '../../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import {
  appendUnmodeledContent,
  type ClaudeProviderFrameFallback
} from '../launch/claude-structured-provider-fallback'
import {
  CLAUDE_RELAY_CONTINUATION_KEY,
  type createClaudeStreamedBlockRegistry
} from './claude-streamed-block-identity'
import type { createClaudeStreamedTextCheckpoints } from './claude-streamed-text-checkpoints'
import type { ClaudeStreamedThinking } from './claude-streamed-thinking'
import type {
  ClaudeProvisionalRowCorrections,
  ClaudeRowStamp
} from '../../subagents/claude-provisional-row-corrections'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeSubagentIdentities } from '../../subagents/claude-subagent-identities'
import {
  claudeStreamTurnSource,
  claudeStreamTurnStartSource,
  claudeTurnOpenedBySendEcho,
  type ClaudeTurnSource
} from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import type { ClaudeAssistantFailures } from './claude-assistant-failures'
import type { ClaudeUsageLimits } from './claude-usage-limits'
import type { ClaudeThreadGoal } from './claude-thread-goal'
import { journalClaudeCompaction } from './claude-journal-compactions'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

export type ClaudeMessageJournalContext = {
  sink: StructuredAgentSessionEventSink
  tools: Map<string, ClaudeToolUse>
  streamedBlocks: ReturnType<typeof createClaudeStreamedBlockRegistry>
  streamedText: ReturnType<typeof createClaudeStreamedTextCheckpoints>
  streamedThinking: ClaudeStreamedThinking
  subagents: ClaudeSubagentIdentities
  toolOrigins: ClaudeToolOriginRegistry
  backgroundTasks: ClaudeBackgroundTaskRows
  providerFallback: ClaudeProviderFrameFallback
  /** Stamp producer identity and retain rows needing later identity corrections. */
  corrections: ClaudeProvisionalRowCorrections
  turn: ClaudeOpenTurn
  assistantFailures: ClaudeAssistantFailures
  usageLimits: ClaudeUsageLimits
  threadGoal: ClaudeThreadGoal
}

export function journalClaudeStream(
  ctx: ClaudeMessageJournalContext,
  message: Record<string, unknown>,
  observedAt: number
): boolean {
  const placed = ctx.streamedBlocks.placeAt(message)
  const delta = ctx.streamedBlocks.observe(message, observedAt)
  const thinking = ctx.streamedThinking.observe(message, observedAt)
  // Prefer message_start; use the first content delta for older streams that omit it.
  const source =
    delta || thinking ? claudeStreamTurnSource(message) : claudeStreamTurnStartSource(message)
  ctx.turn.ensureOpen(message, source, observedAt)
  if (delta) {
    ctx.streamedText.append(delta.identity, delta.text, delta.parentToolUseId)
  }
  return placed || delta !== null || thinking
}

export function journalClaudeMessage(
  ctx: ClaudeMessageJournalContext,
  message: Record<string, unknown>,
  startsTurn: boolean,
  observedAt: number,
  /** Host clock on the submission that produced this send, when known. */
  requestedAt?: number,
  clientMessageId?: string
): boolean {
  if (journalClaudeCompaction(ctx, message, observedAt)) {
    return true
  }
  const envelope = readClaudeMessageEnvelope(message)
  if (!envelope) {
    return false
  }
  let changed = false
  const results = claudeToolResults(envelope)
  // Tool results belong to their caller, including child callers; preserve its reference for later corrections.
  // Other rows belong to the envelope producer so child output cannot become root activity.
  const producedByCaller = results.some((result) => result.toolUseId === envelope.parentToolUseId)
  const producerRef =
    producedByCaller && envelope.parentToolUseId !== null
      ? ctx.toolOrigins.childOwnerRef(envelope.parentToolUseId)
      : envelope.parentToolUseId
  const stamp = ctx.corrections.stampFor(producerRef)
  const outputEnvelope = claudeOutputEnvelope(envelope)
  ctx.threadGoal.observe(message)
  const source: ClaudeTurnSource = {
    sessionId: envelope.sessionId,
    uuid: envelope.uuid,
    assistant: envelope.role === 'assistant'
  }
  const openOutputTurn = (): void => ctx.turn.ensureOpen(message, source, observedAt)
  const messageBody = claudeMessageBody(outputEnvelope)
  const ordinaryFailure =
    typeof message.api_error === 'string' && message.api_error !== 'usage_limit_reached'
      ? {
          kind: 'status' as const,
          tone: 'error' as const,
          ...agentSessionFailureWords(
            { kind: 'providerRejected' },
            { agentName: 'Claude', provider: 'claude', surface: 'row' }
          )
        }
      : null
  const terminal =
    envelope.role === 'assistant' &&
    producerRef === null &&
    (typeof message.api_error === 'string' || message.error === 'rate_limit')
  if (
    envelope.role === 'assistant' &&
    (messageBody || typeof message.api_error === 'string' || message.error === 'rate_limit')
  ) {
    openOutputTurn()
  }
  const usageLimit = ctx.usageLimits.assistant(message, ctx.turn)
  const body =
    ctx.assistantFailures.assistant(message, ctx.turn.id) ??
    usageLimit ??
    ctx.threadGoal.report(message, claudeMessageIdentity(envelope), observedAt) ??
    messageBody ??
    ordinaryFailure
  const terminalIdentity = terminal && ctx.turn.identity && usageLimit ? ctx.turn.identity : null
  const streamed =
    body && envelope.role === 'assistant' ? ctx.streamedBlocks.reconcile(envelope) : null
  const identity = streamed?.identity ?? claudeMessageIdentity(envelope)
  ctx.streamedText.forget(agentJournalItemKey(identity))
  if (streamed?.retired) {
    ctx.streamedText.forget(agentJournalItemKey(streamed.retired))
    ctx.sink.appendTombstone(streamed.retired, { lifecycle: true })
  }
  const thinking = ctx.streamedThinking.finalize(
    outputEnvelope,
    observedAt,
    message[CLAUDE_RELAY_CONTINUATION_KEY] !== undefined
  )
  if (body) {
    // Open before appending so backward scans include the turn's first output.
    ctx.turn.ensureOpen(message, source, observedAt)
    if (terminalIdentity) {
      writeClaudeTerminalFailure(ctx.sink, terminalIdentity, body)
    } else {
      ctx.sink.appendItem(identity, body, { ...stamp(identity, body), lifecycle: true })
      if (!streamed && envelope.messageId && message[CLAUDE_RELAY_CONTINUATION_KEY]) {
        ctx.streamedBlocks.holdUnplaced({ ...envelope, messageId: envelope.messageId }, (row) => {
          ctx.sink.appendItem(row, body, { ...stamp(row, body), lifecycle: true })
          ctx.sink.appendTombstone(identity, { lifecycle: true })
        })
      }
    }
    changed = true
  }
  const stopHookFeedback = claudeEnvelopeStopHookFeedbackRow(envelope)
  if (stopHookFeedback) {
    const goalCheck = ctx.threadGoal.recordGoalCheck(envelope)
    ctx.turn.ensureOpen(message, source, observedAt)
    if (goalCheck?.reopened) {
      const { identity: goalIdentity, body: goalBody } = goalCheck.reopened
      ctx.sink.appendItem(goalIdentity, goalBody, {
        ...stamp(goalIdentity, goalBody),
        lifecycle: true
      })
    }
    if (goalCheck) {
      stopHookFeedback.presentation = AGENT_SESSION_GOAL_CHECK_PRESENTATION
      stopHookFeedback.text = `Stop hook feedback: ${goalCheck.reason}`
    }
    ctx.sink.appendItem(identity, stopHookFeedback, {
      ...stamp(identity, stopHookFeedback),
      lifecycle: true
    })
    changed = true
  }
  for (const tool of claudeToolUses(outputEnvelope)) {
    ctx.turn.ensureOpen(message, source, observedAt)
    ctx.tools.set(tool.id, tool)
    // Record child-owned calls here: grandchild frames name their tool IDs, absent from the root transcript.
    if (envelope.parentToolUseId) {
      ctx.toolOrigins.recordChildOwned(tool.id, envelope.parentToolUseId)
    } else {
      ctx.toolOrigins.recordTopLevel(tool.id)
    }
    const toolIdentity = claudeToolIdentity(envelope.sessionId, tool.id)
    const toolBody = claudeToolBody({ tool })
    writeClaudeToolRow(ctx, message, envelope, toolIdentity, toolBody, 'open', stamp)
    changed = true
  }
  for (const result of results) {
    const tool = ctx.tools.get(result.toolUseId) ?? {
      id: result.toolUseId,
      name: 'tool',
      input: null
    }
    const resultIdentity = claudeToolIdentity(envelope.sessionId, result.toolUseId)
    const resultBody = claudeToolBody({ tool, result })
    writeClaudeToolRow(ctx, message, envelope, resultIdentity, resultBody, 'close', stamp)
    if (
      results.length === 1 &&
      envelope.parentToolUseId === null &&
      tool.name === 'Monitor' &&
      ctx.toolOrigins.has(result.toolUseId)
    ) {
      ctx.backgroundTasks.observeMonitorToolResult(
        claudeRecord(message.tool_use_result)?.taskId,
        result.toolUseId
      )
    }
    ctx.tools.delete(result.toolUseId)
    changed = true
  }
  if (thinking) {
    ctx.turn.ensureOpen(message, source, observedAt)
    // Preserve this terminal write under pressure so the thinking row cannot stay open.
    ctx.sink.appendItem(thinking.identity, thinking.body, {
      ...stamp(thinking.identity, thinking.body),
      ...(thinking.startedAt === undefined ? {} : { observedAt: thinking.startedAt }),
      lifecycle: true
    })
    changed = true
  }
  changed =
    appendUnmodeledContent(ctx.providerFallback, outputEnvelope, message, openOutputTurn, stamp) ||
    changed
  const sendEchoTurn = claudeTurnOpenedBySendEcho({
    envelope,
    frame: message,
    startsTurn,
    observedAt,
    ...(requestedAt === undefined ? {} : { requestedAt }),
    userItemId: agentJournalItemKey(identity)
  })
  if (sendEchoTurn) {
    ctx.turn.allowReopen()
    // Output can open the send's turn before its echo confirms delivery.
    if (!clientMessageId || ctx.turn.userItemId !== agentJournalSubmissionKey(clientMessageId)) {
      ctx.turn.open(sendEchoTurn, observedAt)
    } else {
      ctx.turn.confirmProviderCycle()
    }
  }
  if (changed) {
    ctx.sink.publish()
  }
  return true
}

/** A followed forked command's delayed call or result keeps the row its own transcript already
 *  settled, written once; every other tool row is written as it comes. */
function writeClaudeToolRow(
  ctx: ClaudeMessageJournalContext,
  message: Record<string, unknown>,
  envelope: ClaudeMessageEnvelope,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  change: 'open' | 'close',
  stamp: ClaudeRowStamp
): void {
  const options = { ...stamp(identity, body), lifecycle: true }
  const agentId = typeof message.agent_id === 'string' ? message.agent_id : null
  const followed =
    agentId !== null &&
    envelope.parentToolUseId?.startsWith('forked-command-') === true &&
    ctx.subagents.forkedCommands?.guardsCall(agentId) === true
  const revise = ctx.sink.tryReviseResolvedItem
  if (followed && revise) {
    const reserved = estimateStructuredAgentSessionItemBytes(identity, body)
    revise(reserved, { kind: 'guarded-item', identity, body, change }, options)
  } else {
    ctx.sink.appendItem(identity, body, options)
  }
}
