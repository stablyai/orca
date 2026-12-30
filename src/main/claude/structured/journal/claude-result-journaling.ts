import type { ClaudeCommandAnswer } from '../turns/claude-replay-turn-resolution'
import { endedRunningAgentJournalToolCall } from '#shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { claudeToolBody, claudeToolIdentity } from './claude-structured-item-translation'
import { writeClaudeUnseenToolResult } from './claude-unseen-tool-result'
import { structuralValuesEqualIgnoringUndefined } from '../../../../shared/collections/structural-value-equality'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderDiagnostic } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalTurnOutcome } from '../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { writeClaudeTerminalFailure } from './claude-terminal-failure'
import { endClaudeStreams } from './claude-open-stream-endings'
import { claudeResultEndedStepEarly, claudeResultOutcome } from '../turns/claude-result-outcome'
import { writeClaudeStopReadings, type ClaudeStopCheck } from '../../claude-stop-readings'
import { journalClaudeGoal } from '../../claude-goal-journaling'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type { ClaudeContextFacts } from '../../context-usage/claude-context-facts'
import {
  claudeCommandEnd,
  releaseClaudeCommandEvidence,
  type ClaudeCommandTurn
} from '../turns/claude-command-turn'
import { writeClaudeAutoCompactionFailure } from './claude-journal-compactions'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import type { ClaudeJournalPrompts } from './claude-structured-journal-prompts'
import { claudeResultFailure } from '../launch/claude-structured-provider-fallback'
import { claudeTurnEndForResult, type ClaudeTurnEnd } from '../turns/claude-turn-lifecycle-item'
import { prepareClaudeResultDisclosure, type ClaudeEndingTurn } from './claude-result-disclosure'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeGoalBackgroundWork } from '../../background-tasks/claude-background-task-tracker'
import type { ClaudeJournalTranslatorDeps } from './claude-journal-translator-contract'

export type ClaudeResultJournalContext = Pick<
  ClaudeMessageJournalContext,
  | 'sink'
  | 'tools'
  | 'streamedBlocks'
  | 'streamedText'
  | 'streamedThinking'
  | 'providerFallback'
  | 'corrections'
  | 'turn'
  | 'assistantFailures'
  | 'usageLimits'
  | 'threadGoal'
> & {
  prompts: ClaudeJournalPrompts
  context: ClaudeContextFacts
  goalBackgroundWork: () => ClaudeGoalBackgroundWork
  acceptStartupFailure?: ClaudeJournalTranslatorDeps['acceptStartupFailure']
  steerAwaitingEcho: () => boolean
}

function endUnansweredAdvisors(
  { tools, sink }: Pick<ClaudeResultJournalContext, 'tools' | 'sink'>,
  turnScope: AgentJournalTurnScope
): void {
  for (const tool of tools.values()) {
    const call = tool.subagentServerCall
    if (!call || call.ended || tool.name !== 'advisor') {
      continue
    }
    // A retry gets a new ID. Keep the original input for a late result under the old ID.
    call.ended = true
    writeClaudeUnseenToolResult(
      sink,
      claudeToolIdentity(call.sessionId, tool.id),
      endedRunningAgentJournalToolCall(claudeToolBody({ tool }), 'unverifiable'),
      { turnScope, lifecycle: true }
    )
  }
}

/** A Stop changes only an unaborted error's reading; the writer decides it at its position. */
function claudeResultStopCheck(
  turnId: string | null,
  message: Record<string, unknown>,
  endedAt: number
): ClaudeStopCheck | null {
  return turnId !== null && claudeResultOutcome(message) !== claudeResultOutcome(message, true)
    ? { turnId, endedAt, failure: true }
    : null
}

/** The steer continues this open turn, so only the cut-off step's streamed output ends here. */
function holdClaudeTurnForSteer(
  ctx: ClaudeResultJournalContext,
  message: Record<string, unknown>,
  turnId: string | null,
  observedAt: number
): void {
  ctx.assistantFailures.clearRootAuthFailure(turnId)
  ctx.corrections.abandon()
  endClaudeStreams(
    ctx.streamedThinking,
    ctx.streamedText,
    ctx.streamedBlocks,
    String(message.session_id),
    observedAt
  )
  ctx.turn.holdForSteer(claudeTurnEndForResult(message, observedAt))
}

/** A command's quota cause needs its own failed verdict, not only a failed envelope. */
function claudeCompactionFailure(
  command: ClaudeCommandTurn | null,
  outcome: AgentJournalTurnOutcome | undefined,
  resultFailed: boolean
): { detail?: ProviderDiagnostic } | undefined {
  return command && outcome === 'failure' && (command.failed !== null || resultFailed)
    ? { ...command.failed }
    : undefined
}

/** A Stop can suppress the result at the writer, leaving only the compaction row. */
function writeStoppedCompactionRow(
  sink: ClaudeResultJournalContext['sink'],
  stopCheck: ClaudeStopCheck | null,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  turnScope: AgentJournalTurnScope
): void {
  if (!stopCheck) {
    return
  }
  writeClaudeStopReadings(
    sink,
    stopCheck,
    {
      ran: null,
      stopped: { kind: 'literal', identity, body },
      reservedBytes: estimateStructuredAgentSessionItemBytes(identity, body)
    },
    { turnScope },
    { publish: false }
  )
}

function settleClaudeRootTurn(
  { turn, corrections, streamedText, streamedBlocks, context }: ClaudeResultJournalContext,
  message: Record<string, unknown>,
  observedAt: number,
  commandEnd: ClaudeTurnEnd | undefined,
  authFailed: boolean,
  stopCheck: ClaudeStopCheck | null
): void {
  turn.suppressReopenOnFailure(message.is_error === true || authFailed)
  corrections.abandon()
  streamedText.finish({ completedAt: observedAt })
  const replyEnd = claudeTurnEndForResult(message, observedAt)
  context.settle(
    message,
    commandEnd ?? (authFailed ? { ...replyEnd, state: 'completed', outcome: 'failure' } : replyEnd),
    stopCheck && !commandEnd
      ? { check: stopCheck, end: claudeTurnEndForResult(message, observedAt, true) }
      : undefined
  )
  streamedBlocks.clear()
  streamedText.settle()
}

export function journalClaudeResult(
  ctx: ClaudeResultJournalContext,
  message: Record<string, unknown>,
  observedAt: number,
  commandAnswer?: ClaudeCommandAnswer
): void {
  const { sink, turn, assistantFailures } = ctx
  // Child results can report failures but must never settle the root turn.
  const settlesTurn = isRootClaudeFrame(message)
  const ending: ClaudeEndingTurn = {
    id: settlesTurn ? turn.id : null,
    scope: turn.turnScope,
    identity: turn.identity,
    startedAt: turn.startedAt,
    usageLimitEvidence: turn.usageLimitEvidence
  }
  const stopCheck = claudeResultStopCheck(ending.id, message, observedAt)
  // Retry owed prompt cancellations before a command result can return.
  if (settlesTurn) {
    ctx.prompts.retryPendingCancellations()
  }
  const command = settlesTurn ? turn.command : null
  const commandResult = command
    ? claudeCommandEnd(command, message, observedAt, commandAnswer)
    : null
  if (command && !commandResult) {
    if (commandAnswer === 'waits') {
      releaseClaudeCommandEvidence(sink, turn, ctx.usageLimits)
    }
    return
  }
  const endsReply = settlesTurn && !command
  // Orca interrupted the retries of a rejected credential, so the cut-short result is that failure.
  const authRetry = endsReply ? assistantFailures.takeAuthFailure(ending.id, message) : null
  if (endsReply && !authRetry && claudeResultEndedStepEarly(message) && ctx.steerAwaitingEcho()) {
    holdClaudeTurnForSteer(ctx, message, ending.id, observedAt)
    return
  }
  if (endsReply) {
    const reclassifiedAuth = assistantFailures.reclassifyFromResult(message, ending.id)
    if (reclassifiedAuth) {
      sink.appendItem(reclassifiedAuth.identity, reclassifiedAuth.row, {
        turnScope: ending.scope,
        lifecycle: true
      })
    }
  }
  const failure = claudeResultFailure(message)
  const compactionFailure = claudeCompactionFailure(
    command,
    commandResult?.end.outcome,
    failure !== null
  )
  const usageLimit = settlesTurn
    ? ctx.usageLimits.result(
        message,
        observedAt,
        endsReply && failure !== null,
        ending.usageLimitEvidence,
        compactionFailure,
        turn.usageLimitAttempt
      )
    : null
  // A sign-in or model notice from the hidden reply outranks quota, as on an ordinary send.
  // Non-401 denials, external-auth errors, and upstream api_errors leave the failure to the result.
  const notice = compactionFailure
    ? assistantFailures.commandNotice(command?.notice ?? null, message)
    : null
  // A retry that got through before the interrupt landed is no failure.
  const authFailure = claudeResultOutcome(message) === 'success' ? null : authRetry
  const terminalFailure =
    notice || usageLimit || (authFailure && !authFailure.shown ? authFailure.row : null)

  if (command && commandResult?.row) {
    const { end, row } = commandResult
    if (!terminalFailure) {
      const compacted = end.outcome === 'success' ? command.compacted : null
      sink.appendItem(compacted ?? command.resultIdentity, row, { turnScope: ending.scope })
    } else if (stopCheck) {
      writeStoppedCompactionRow(sink, stopCheck, command.resultIdentity, row, ending.scope)
    }
  }
  const terminalShown = terminalFailure !== null && ending.identity !== null
  const disclose = prepareClaudeResultDisclosure(ctx, message, {
    ending,
    settlesTurn,
    failure,
    usageLimit,
    terminalShown,
    stopCheck
  })
  const contextFull = endsReply
    ? writeClaudeAutoCompactionFailure(
        sink,
        turn,
        message,
        disclose && !terminalShown && !usageLimit ? failure : null,
        (identity, body) => writeStoppedCompactionRow(sink, stopCheck, identity, body, ending.scope)
      )
    : null
  if (terminalShown) {
    writeClaudeTerminalFailure(sink, ending.identity, terminalFailure, stopCheck)
  }
  if (settlesTurn) {
    settleClaudeRootTurn(
      ctx,
      message,
      observedAt,
      commandResult?.end,
      authFailure !== null,
      stopCheck
    )
    if (usageLimit && ending.identity) {
      endUnansweredAdvisors(ctx, ending.scope)
    }
  }
  const goal = ctx.threadGoal.settle(
    message,
    {
      backgroundWork: ctx.goalBackgroundWork(),
      stoppable: ending.id !== null,
      turnStartedAt: ending.startedAt
    },
    observedAt
  )
  if (goal) {
    journalClaudeGoal(sink, goal, ending.id, observedAt, ending.scope)
  }
  disclose?.(contextFull)
}

export function settleClaudeIdle(
  ctx: Pick<ClaudeResultJournalContext, 'turn' | 'sink' | 'tools'>,
  at: number
): void {
  const { turn, sink } = ctx
  const { admitted, refusal } = turn.usageLimitEvidence ?? {}
  const identity = turn.identity
  if (
    !turn.command &&
    identity &&
    refusal &&
    !structuralValuesEqualIgnoringUndefined(admitted, refusal.failure.usageLimit ?? {})
  ) {
    writeClaudeTerminalFailure(sink, identity, refusal)
  }
  if (identity && turn.usageLimitEvidence?.cause === 'quota') {
    endUnansweredAdvisors(ctx, turn.turnScope)
  }
  turn.settle({ state: 'completed', completedAt: at })
}
