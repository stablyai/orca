import { writeClaudeTerminalFailure } from './claude-terminal-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeBackgroundTaskRows } from '../../background-tasks/claude-background-task-rows'
import { isOrcaWorkerStartTool } from '../../../../shared/cli/orca-cli-invocations'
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
  type ClaudeToolUse
} from './claude-structured-item-translation'
import { readClaudeBackgroundTaskLaunch } from '#shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-task-notifications'
import { endedJournalReasoning } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'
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
import type { ClaudeProvisionalRowCorrections } from '../../subagents/claude-provisional-row-corrections'
import type { ClaudeSubagentIdentities } from '../../subagents/claude-subagent-identities'
import {
  claudeStreamTurnSource,
  isRootClaudeFrame,
  claudeStreamTurnStartSource,
  claudeTurnOpenedBySendEcho,
  type ClaudeTurnSource
} from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import type { ClaudeAssistantFailures } from './claude-assistant-failures'
import type { ClaudeUsageLimits } from './claude-usage-limits'
import { claudeCommandOutcome } from './claude-command-outcome'
import type { ClaudeCommandOutputTails } from './claude-command-output-tails'
import type { ClaudeThreadGoal } from './claude-thread-goal'
import { journalClaudeCompaction } from './claude-journal-compactions'
import type { ClaudeMcpAppCapture } from '../mcp-apps/claude-mcp-apps'
import { writeMcpAppRow } from '../../../native-chat/mcp-apps/mcp-app-row-write'
import { claudeJournalEditPatch } from '../../../native-chat/transcript-decoding/claude-edit-patch'
import { writeClaudeUnseenToolResult } from './claude-unseen-tool-result'

export type ClaudeMessageJournalContext = {
  sink: StructuredAgentSessionEventSink
  tools: Map<string, ClaudeToolUse>
  streamedBlocks: ReturnType<typeof createClaudeStreamedBlockRegistry>
  streamedText: ReturnType<typeof createClaudeStreamedTextCheckpoints>
  streamedThinking: ClaudeStreamedThinking
  subagents: ClaudeSubagentIdentities
  toolOrigins: ClaudeToolOriginRegistry
  /** True for a forwarded top-level Monitor tool call. */
  isMonitorCall: (toolUseId: string) => boolean
  backgroundTasks: ClaudeBackgroundTaskRows
  providerFallback: ClaudeProviderFrameFallback
  /** Stamp producer identity and retain rows needing later identity corrections. */
  corrections: ClaudeProvisionalRowCorrections
  turn: ClaudeOpenTurn
  assistantFailures: ClaudeAssistantFailures
  usageLimits: ClaudeUsageLimits
  threadGoal: ClaudeThreadGoal
  commandOutput: ClaudeCommandOutputTails
  mcpApps?: ClaudeMcpAppCapture
}

export function journalClaudeStream(
  ctx: ClaudeMessageJournalContext,
  message: Record<string, unknown>,
  observedAt: number
): boolean {
  const placed = ctx.streamedBlocks.placeAt(message)
  const delta = ctx.streamedBlocks.observe(message)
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
  const root = isRootClaudeFrame(message)
  if (
    envelope.role === 'assistant' &&
    (messageBody || typeof message.api_error === 'string' || message.error === 'rate_limit')
  ) {
    openOutputTurn()
  }
  const usageLimit =
    root || producerRef !== null ? ctx.usageLimits.assistant(message, observedAt, ctx.turn) : null
  const body =
    ctx.assistantFailures.assistant(message, ctx.turn.id) ??
    usageLimit ??
    ctx.threadGoal.report(message, claudeMessageIdentity(envelope), observedAt) ??
    messageBody ??
    ordinaryFailure
  const terminalIdentity = root && usageLimit ? ctx.turn.identity : null
  const streamed =
    body && envelope.role === 'assistant' ? ctx.streamedBlocks.reconcile(envelope) : null
  // Claude sends a reply's whole text only once that text has ended.
  if (messageBody && envelope.role === 'assistant') {
    Object.assign(messageBody, endedJournalReasoning(streamed ? observedAt : undefined))
  }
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
      const evidence = ctx.turn.usageLimitEvidence
      if (
        writeClaudeTerminalFailure(ctx.sink, terminalIdentity, body) &&
        evidence?.cause === 'quota' &&
        body === usageLimit
      ) {
        evidence.admitted = usageLimit.failure.usageLimit ?? {}
      }
    } else {
      ctx.sink.appendItem(identity, body, { ...stamp(identity, body), lifecycle: true })
      if (producerRef === null) {
        ctx.assistantFailures.noteRootWritten(ctx.turn.id, identity, body)
      }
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
      ctx.toolOrigins.recordTopLevel(
        tool.id,
        ctx.turn.identity && !isOrcaWorkerStartTool(tool.name, tool.input)
          ? agentJournalItemKey(ctx.turn.identity)
          : undefined
      )
    }
    const toolIdentity = claudeToolIdentity(envelope.sessionId, tool.id)
    const toolBody = claudeToolBody({ tool })
    ctx.sink.appendItem(toolIdentity, toolBody, {
      ...stamp(toolIdentity, toolBody),
      lifecycle: true
    })
    changed = true
  }
  for (const result of results) {
    const seen = ctx.tools.get(result.toolUseId)
    const tool = seen ?? { id: result.toolUseId, name: 'tool', input: null }
    const resultIdentity = claudeToolIdentity(envelope.sessionId, result.toolUseId)
    const editPatch = results.length === 1 ? claudeJournalEditPatch(message, tool.input) : null
    const { output, ...ended } = claudeCommandOutcome(tool, result)
    const outcome = { ...ended, ...ctx.commandOutput.end(result.toolUseId) }
    const resultBody = claudeToolBody({ tool, result: { ...result, output }, editPatch, outcome })
    if (
      results.length === 1 &&
      envelope.parentToolUseId === null &&
      !result.failed &&
      readClaudeBackgroundTaskLaunch(tool.name, message.tool_use_result)
    ) {
      resultBody.backgroundLaunch = true
    }
    const resultOptions = stamp(resultIdentity, resultBody)
    const written = { ...resultOptions, lifecycle: true }
    if (seen) {
      ctx.sink.appendItem(resultIdentity, resultBody, written)
    } else {
      writeClaudeUnseenToolResult(ctx.sink, resultIdentity, resultBody, written)
    }
    // One result per frame names its own `tool_use_result`; otherwise the row's text stands in.
    const toolUseResult =
      results.length === 1 && message.tool_use_result !== undefined
        ? message.tool_use_result
        : result.output
    ctx.mcpApps?.observe(tool, toolUseResult, result.failed, (mcpApp) => {
      const withApp = { ...resultBody, mcpApp }
      // Stamped again: a subagent's attribution may have settled, or still be pending, since then.
      const options = stamp(resultIdentity, withApp, resultOptions.turnScope)
      writeMcpAppRow(ctx.sink, resultIdentity, withApp, options)
    })
    if (
      results.length === 1 &&
      envelope.parentToolUseId === null &&
      ctx.isMonitorCall(result.toolUseId)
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
      if (clientMessageId) {
        ctx.usageLimits.adoptAttempt(sendEchoTurn, agentJournalSubmissionKey(clientMessageId))
      }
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
