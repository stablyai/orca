import type { ClaudeWorkMove } from '../../child-work/claude-running-step'
import * as dispatchInput from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { withClaudeMcpAppContext } from '../mcp-apps/claude-mcp-apps'
import { peekMcpAppModelContext } from '../../../native-chat/mcp-apps/mcp-app-model-context'
import { randomUUID } from 'node:crypto'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import { isAbortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import {
  forgetRetiredWaiter,
  forgetWaiter,
  retireWaiter,
  waitForReplay
} from './claude-structured-dispatch-waiters'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { admitClaudeModelCommand, type ClaudeModelCommand } from '../turns/claude-model-command'
import type { ClaudeLateDispatchSettlement } from '../turns/claude-replay-turn-resolution'
import {
  claudeDispatchContentKey,
  claudeDispatchContentRejection,
  claudeDispatchInvokesSlashCommand,
  claudeDispatchRenamesSession,
  claudeDispatchMessageContent,
  claudeDispatchRejection,
  rejectClaudeBuiltinReset
} from './claude-structured-dispatch-content'
import { withClaudeMcpSkill } from '../mcp-skills/claude-mcp-skill-session'
import { claudeNextJoinsCompactedRequest } from '../../cli-capabilities/claude-hook-event-versions'
import { dispatchWriteOutcomeUnknownReason } from '../../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import { DISPATCH_REJECTED_QUEUE_FULL } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  claudeUnwrittenUserMessageError,
  claudeUserMessageWasProvablyUnwritten
} from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { AgentSessionPreDispatchError } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
import {
  ClaudeEffortValidationError,
  isAgentSessionOptionRejectedError
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { ClaudeControlRequestError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import {
  keptClaudeAgentRelay,
  noteClaudeAgentReplaced
} from '../../relay/claude-kept-agent-connection'
import * as admission from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'

const MAX_ACTIVE_DISPATCH_WAITERS = 64

export function settleCancelledClaudeDispatchWaiters(
  session: ClaudeSession,
  cancelledUuids: readonly string[],
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  rejectClaudeDispatchWaiters(
    session,
    cancelledUuids,
    agentSessionFailureFact('cancelled'),
    onSettledLate
  )
}

export function rejectClaudeDispatchWaiters(
  session: ClaudeSession,
  uuids: readonly string[],
  fact: SubmissionRejectionFact,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  const named = new Set(uuids)
  const activeWaiters = session.dispatchWaiters.filter((waiter) => named.has(waiter.sentUuid))
  const retiredWaiters = session.retiredDispatchWaiters.filter((waiter) =>
    named.has(waiter.sentUuid)
  )
  // Release and report each waiter together to preserve host ownership.
  const report = (waiter: ClaudeDispatchWaiter): void => {
    if (waiter.clientMessageId) {
      onSettledLate?.({
        clientMessageId: waiter.clientMessageId,
        state: 'rejected',
        unrun: true,
        ...claudeDispatchRejection(fact)
      })
    }
  }
  for (const waiter of activeWaiters) {
    forgetWaiter(session, waiter)
    waiter.resolve(null)
    report(waiter)
  }
  for (const waiter of retiredWaiters) {
    forgetRetiredWaiter(session, waiter)
    report(waiter)
  }
}

/** Retain uncertain sends for late replay; never resend messages that may already have run. */
export function releaseClaudeDispatchWaitersInDoubt(
  session: ClaudeSession,
  waiters: readonly ClaudeDispatchWaiter[],
  reason: string,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  for (const waiter of waiters) {
    retireWaiter(session, waiter)
    waiter.resolve(null)
    if (waiter.clientMessageId) {
      onSettledLate?.({ clientMessageId: waiter.clientMessageId, state: 'unknown', reason })
    }
  }
}

/** Retain bounded waiter identities after exit so late replay can still settle delivery. */
export function retireClaudeDispatchWaiters(session: ClaudeSession): void {
  // A copy: retiring removes each from the list.
  const waiters = [...session.dispatchWaiters]
  for (const waiter of waiters) {
    retireWaiter(session, waiter)
    waiter.resolve(null)
  }
}

function claudeWriteFailureRejection(error: unknown): AgentJournalDispatchRejection {
  console.warn('[claude-dispatch] message could not be handed to Claude:', error)
  return claudeDispatchRejection(agentSessionFailureFact('writeFailed'))
}

export async function dispatchClaudeTurn(
  session: ClaudeSession,
  input: Partial<dispatchInput.StructuredAgentSessionDispatchInput> & {
    body: AgentJournalMessageItem
    sentUuid?: string
  },
  /** `moveWork` is set for a steer. */
  beforeDispatch?: () => Promise<{
    moveWork?: ClaudeWorkMove
    modelCommand?: ClaudeModelCommand
  }>
): Promise<AgentSessionDispatchOutcome> {
  let content: unknown[]
  try {
    content = await claudeDispatchMessageContent(input.body)
    rejectClaudeBuiltinReset(content, session.commands)
  } catch (error) {
    return { state: 'rejected', ...claudeDispatchContentRejection(error) }
  }
  let clientComposed = false
  try {
    const expanded = await withClaudeMcpSkill(session, content, input.signal)
    content = expanded.content
    clientComposed = expanded.clientComposed
  } catch (error) {
    if (isAbortSignalReason(input.signal, error)) {
      throw error
    }
    return { state: 'rejected', ...claudeDispatchContentRejection(error) }
  }
  if (session.dispatchWaiters.length >= MAX_ACTIVE_DISPATCH_WAITERS) {
    return { state: 'rejected', ...claudeDispatchRejection(agentSessionFailureFact('queueFull')) }
  }
  // Classify the mapped trailing prompt so command detection matches what Claude receives.
  const acceptsResult = claudeDispatchInvokesSlashCommand(content)
  // A command keeps its own words; the apps' context waits for the next prompt, as it does for a
  // send that never reached Claude.
  const appContext = acceptsResult ? null : peekMcpAppModelContext(input.sessionId)
  content = withClaudeMcpAppContext(content, appContext?.text)
  const sentUuid =
    input.sentUuid ??
    (input.sessionId && input.clientMessageId
      ? claudePromptUuidForSubmission(
          input.sessionId,
          agentJournalSubmissionKey(input.clientMessageId)
        )
      : randomUUID())
  const renamesSession = claudeDispatchRenamesSession(content)
  const arm = () => {
    session.historyCatchUp?.abort()
    ++session.dispatchSequence
    const replay = waitForReplay(
      session,
      acceptsResult,
      sentUuid,
      claudeDispatchContentKey(content),
      input.clientMessageId ?? null,
      input.requestedAt ?? null
    )
    if (renamesSession) {
      replay.waiter.renamesSession = true
    }
    // Only a command dispatch names its own uuid.
    replay.waiter.command = input.sentUuid !== undefined
    return replay
  }
  const message: Record<string, unknown> = {
    type: 'user',
    uuid: sentUuid,
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: session.providerSessionId,
    ...(clientComposed ? { client_composed: true } : {})
  }
  const checkTarget = () => {
    const turn = session.translator
    const active = turn?.openTurnHasInputWork ? turn.currentTurnId : null
    dispatchInput.assertLiveInputTurn(input.liveTurnId, active)
  }
  const pending = { replay: beforeDispatch ? undefined : arm() }
  let onceWritten = () => {}
  const authorize = beforeDispatch
    ? async () => {
        checkTarget()
        const { moveWork, modelCommand } = await beforeDispatch()
        const checkConnection = () => {
          if (session.connection.closed || session.connection.faulted) {
            throw claudeUnwrittenUserMessageError(new Error('Claude connection closed'))
          }
          checkTarget()
        }
        await admission.admitStructuredAgentSessionInput(
          input.admitFreshInput,
          () => {
            if (session.dispatchWaiters.length >= MAX_ACTIVE_DISPATCH_WAITERS) {
              throw claudeUnwrittenUserMessageError(new Error(DISPATCH_REJECTED_QUEUE_FULL))
            }
            checkConnection()
            pending.replay = arm()
            if (
              modelCommand &&
              admitClaudeModelCommand(session, modelCommand, pending.replay.waiter)
            ) {
              input.onModelCommandAdmitted?.()
            }
            if (moveWork) {
              // `now` ends the running step at once; its open turn carries on with this message. `next`
              // lets a step that would lose something end first. `now` would also abort and restart
              // Claude's compaction, so `next` joins the request after the summary. Read at commit,
              // after admission's wait, so the write sees current state.
              const { step } = session.childWork
              const waits = step.wouldLose(input.sentNow === true)
              if (waits) {
                onceWritten = () => step.endSooner(moveWork)
              }
              message.priority =
                waits ||
                (session.compacting &&
                  claudeNextJoinsCompactedRequest(session.translator?.cliVersion))
                  ? 'next'
                  : 'now'
              pending.replay.waiter.steers = true
            }
          },
          checkConnection
        )
      }
    : undefined
  try {
    await (authorize
      ? session.connection.send(message, authorize)
      : session.connection.send(message))
    onceWritten()
  } catch (error) {
    const replay = pending.replay
    if (!replay) {
      // Preserve pre-dispatch aborts for the host's Stop settlement.
      if (
        error instanceof AgentSessionPreDispatchError ||
        error instanceof admission.StructuredAgentSessionInputNotAdmitted ||
        isAbortSignalReason(input.signal, error)
      ) {
        throw error
      }
      // A choice or message that never reached the agent; a CLI control error is reported as is.
      if (claudeAgentCannotTake(session, error)) {
        return await replaceClaudeAgent(session, error)
      }
      if (error instanceof ClaudeEffortValidationError) {
        return {
          state: 'rejected',
          ...claudeDispatchRejection(agentSessionFailureFact('claudeEffortInvalid'))
        }
      }
      if (isAgentSessionOptionRejectedError(error)) {
        return {
          state: 'rejected',
          ...claudeDispatchRejection(
            error.rejection ??
              agentSessionFailureFact(
                'providerRejected',
                error.cause instanceof ClaudeControlRequestError
                  ? { detail: providerDiagnostic(error.message, 'person') }
                  : {}
              )
          )
        }
      }
      return { state: 'rejected', ...claudeWriteFailureRejection(error) }
    }
    const waiter = replay.waiter
    if (waiter.settledUuid) {
      const uuid = await replay.promise
      if (uuid) {
        appContext?.delivered()
        return {
          state: 'accepted',
          providerIdentity: { provider: 'claude', sessionId: session.providerSessionId, uuid }
        }
      }
    }
    if (claudeUserMessageWasProvablyUnwritten(error)) {
      forgetWaiter(session, waiter)
      forgetRetiredWaiter(session, waiter)
      waiter.resolve(null)
      if (claudeAgentCannotTake(session, error)) {
        return await replaceClaudeAgent(session, error)
      }
      // Proven unwritten frames are rejected; ambiguous writes remain unknown.
      return { state: 'rejected', ...claudeWriteFailureRejection(error) }
    }
    if (!waiter.retired) {
      retireWaiter(session, waiter)
      waiter.resolve(null)
    }
    appContext?.delivered()
    return { state: 'unknown', reason: dispatchWriteOutcomeUnknownReason(error) }
  }
  appContext?.delivered()
  // Admit on write: an echo may wait for the current turn; replay settles delivery later.
  return { state: 'admitted' }
}

/** Never written: a kept agent ended or missed an earlier write, or a live agent's input broke. */
function claudeAgentCannotTake(session: ClaudeSession, error: unknown): boolean {
  const unwritten =
    claudeUserMessageWasProvablyUnwritten(error) ||
    (error instanceof Error && claudeUserMessageWasProvablyUnwritten(error.cause))
  if (keptClaudeAgentRelay(session.connection)) {
    return session.connection.closed || unwritten
  }
  return unwritten && session.connection.faulted === true
}

/** The agent can't take it: once it is proven ended, a new one resumes the conversation. */
async function replaceClaudeAgent(
  session: ClaudeSession,
  error: unknown
): Promise<{ state: 'rejected' } & ReturnType<typeof claudeWriteFailureRejection>> {
  if (!(await session.connection.close().catch(() => false))) {
    // Still possibly running: a second agent beside it would split the conversation.
    return { state: 'rejected', ...claudeWriteFailureRejection(error) }
  }
  noteClaudeAgentReplaced(session)
  throw new admission.StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
}
