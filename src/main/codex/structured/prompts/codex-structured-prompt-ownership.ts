import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { errorMessage } from '../../../../shared/errors/error-message'
import * as turnEnd from '../turns/codex-structured-turn-end-settlement'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import {
  answerCodexPrompt,
  prepareCodexPromptAnswer,
  type CodexPreparedAnswer
} from './codex-structured-prompt-replies'
import type { CodexPendingPrompt } from './codex-prompt-registry'
import { codexRepliedItemIds } from './codex-structured-prompt-items'
import {
  requireLiveCodexSession,
  type CodexSession
} from '../session-lifecycle/codex-structured-session-state'
import { interruptCodexTurn } from '../turns/codex-structured-turn-cancellation'
import {
  codexStopTarget,
  interruptOpeningCodexTurn
} from '../turns/codex-structured-turn-open-wait'
import { stopCodexGoal } from '../turns/codex-structured-goal-stop'
import { CODEX_STOP_GRACE_MS } from '../turns/codex-request-end-wait'
import { installCodexRequestedSettings } from '../catalog/codex-structured-requested-settings'

type CancelInput = Parameters<StructuredAgentSessionAdapter['cancelTurn']>[0]
type InterruptTurnInput = Parameters<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>>[0]
type AnswerInput = Parameters<StructuredAgentSessionAdapter['answerPrompt']>[0]

/** Map command-owned journal turns to the provider turn Stop must interrupt. */
function providerTurnId(session: CodexSession, turnId: string): string | undefined {
  return session.translator ? session.translator.commandProviderTurnId(turnId) : turnId
}

/** An unrecovered send may still open a turn that Stop cannot yet name. */
function sendInDoubt(dispatchStatus: CancelInput['dispatchStatus']): boolean {
  return dispatchStatus?.state === 'unknown' && !dispatchStatus.recovered
}

function stoppedTurn(
  outcome: AgentSessionCancelOutcome,
  turnId: string
): AgentSessionCancelOutcome {
  return outcome.cancelled ? { ...outcome, turnId } : outcome
}

/** Fall back to provider bookkeeping when the journal trails an opening turn. */
async function cancelCodexConversation(
  input: Parameters<typeof cancelCodexStructuredTurn>[0],
  session: CodexSession
): Promise<AgentSessionCancelOutcome> {
  const { request, sessions, requestTimeoutMs } = input
  const stoppedAt = request.stoppedAt ?? Date.now()
  const generation = session.acquisitionGeneration
  const liveTurnId = (await request.resolveLiveTurnId?.()) ?? null
  // A command's journal turn can exist before its interruptible provider turn.
  const target = liveTurnId === null ? codexStopTarget(session) : { turnId: liveTurnId }
  // Opening waits can outlive their session; recheck ownership after awaiting.
  const current = (): boolean =>
    sessions.get(request.sessionId) === session &&
    !session.ended &&
    session.fence === request.fence &&
    session.acquisitionGeneration === generation
  if (!current()) {
    return { cancelled: false }
  }
  if (target === null) {
    return sendInDoubt(request.dispatchStatus)
      ? { cancelled: false, refusal: { turnMayOpen: true } }
      : { cancelled: false }
  }
  const journalTurnId = 'opening' in target ? target.opening : target.turnId
  const turnId = liveTurnId === null ? journalTurnId : providerTurnId(session, liveTurnId)
  if (!turnId) {
    return { cancelled: false }
  }
  const interrupt = () =>
    interruptCodexTurn({ session, threadId: session.threadId, turnId, requestTimeoutMs, stoppedAt })
  if (!('opening' in target)) {
    return stoppedTurn(await interrupt(), journalTurnId)
  }
  return stoppedTurn(
    await interruptOpeningCodexTurn(
      session,
      turnId,
      interrupt,
      current,
      stoppedAt + CODEX_STOP_GRACE_MS
    ),
    journalTurnId
  )
}

/** Turn-only interrupt: sends threadId/turnId via turn/interrupt without retiring the process. */
export async function interruptCodexStructuredTurn(
  request: InterruptTurnInput,
  sessions: Map<string, CodexSession>,
  requestTimeoutMs?: number
): Promise<AgentSessionCancelOutcome> {
  const session = sessions.get(request.sessionId)
  if (!session || session.ended || session.fence !== request.fence) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  const turnId = providerTurnId(session, request.turnId)
  if (!turnId) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  return stoppedTurn(
    await interruptCodexTurn({
      session,
      threadId: session.threadId,
      turnId,
      requestTimeoutMs: requestTimeoutMs ?? CODEX_STOP_GRACE_MS
    }),
    request.turnId
  )
}

export async function cancelCodexStructuredTurn(input: {
  request: CancelInput
  sessions: Map<string, CodexSession>
  requestTimeoutMs?: number
}): Promise<AgentSessionCancelOutcome> {
  const { request, sessions, requestTimeoutMs } = input
  const session = requireLiveCodexSession(sessions, request.sessionId)
  if (request.stoppedAt !== undefined && !request.prompt) {
    const generation = session.acquisitionGeneration
    return stopCodexGoal({
      session,
      stoppedAt: request.stoppedAt,
      timeoutMs: requestTimeoutMs,
      current: () =>
        sessions.get(request.sessionId) === session &&
        !session.ended &&
        session.fence === request.fence &&
        session.acquisitionGeneration === generation,
      interrupt: () => cancelCodexConversation(input, session)
    })
  }
  const prompt = request.prompt
  const requestedTurnId = request.turnId
  if (requestedTurnId === undefined) {
    return prompt ? { cancelled: false } : cancelCodexConversation(input, session)
  }
  const turnId = providerTurnId(session, requestedTurnId)
  if (!turnId) {
    return { cancelled: false }
  }
  if (!prompt) {
    return stoppedTurn(
      await interruptCodexTurn({
        session,
        threadId: session.threadId,
        turnId,
        requestTimeoutMs,
        stoppedAt: request.stoppedAt ?? Date.now()
      }),
      requestedTurnId
    )
  }
  if (session.fence !== request.fence) {
    return { cancelled: false }
  }
  const claim = session.prompts.claimBound(prompt.itemId)
  const promptTurnId = claim?.prompt.turnId
  if (!claim || !promptTurnId) {
    if (claim) {
      session.prompts.releaseClaim(claim)
    }
    return { cancelled: false }
  }
  let interruptConfirmed = false
  try {
    const result = await interruptCodexTurn({
      session,
      threadId: claim.prompt.threadId,
      turnId: promptTurnId,
      requestTimeoutMs,
      onConfirmed: () => {
        interruptConfirmed = true
        return session.translator?.cancelPrompt(prompt.itemId) ?? { accepted: true }
      }
    })
    if (!result.cancelled) {
      session.prompts.releaseClaim(claim)
    }
    return result
  } catch (error) {
    if (!interruptConfirmed) {
      session.prompts.releaseClaim(claim)
    }
    throw error
  }
}

function prepareCodexAnswer(
  prompt: CodexPendingPrompt,
  response: AnswerInput['response']
): CodexPreparedAnswer {
  try {
    return prepareCodexPromptAnswer(prompt, response)
  } catch (error) {
    throw new AgentSessionPromptAnswerRejectedError(errorMessage(error))
  }
}

export async function answerCodexStructuredPrompt(input: {
  request: AnswerInput
  sessions: Map<string, CodexSession>
}): Promise<void> {
  const { request, sessions } = input
  const session = sessions.get(request.sessionId)
  if (!session || session.ended || session.fence !== request.fence) {
    throw new AgentSessionPromptUnavailableError(request.itemId)
  }
  const acquisitionGeneration = session.acquisitionGeneration
  const claim = session.prompts.claim(request.itemId, request.kind)
  if (!claim) {
    throw new AgentSessionPromptUnavailableError(request.itemId)
  }
  try {
    const prepared = prepareCodexAnswer(claim.prompt, request.response)
    await request.commit()
    if (
      sessions.get(request.sessionId) !== session ||
      session.ended ||
      session.fence !== request.fence ||
      session.acquisitionGeneration !== acquisitionGeneration ||
      !session.prompts.ownsClaim(claim)
    ) {
      throw new AgentSessionPromptUnavailableError(request.itemId)
    }
    session.translator?.resolvePrompt(request.itemId)
    if (answerCodexPrompt(session.prompts, session.connection, claim, prepared)) {
      request.handedOff?.(codexRepliedItemIds(claim.prompt, claim.itemId))
    }
  } catch (error) {
    session.prompts.releaseClaim(claim)
    throw error
  }
}

/** The reply acknowledges receipt; the translator observes turn completion separately. */
export async function compactCodexStructuredSession(
  sessions: Map<string, CodexSession>,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['compact']>>[0],
  requestTimeoutMs: number | undefined
): ReturnType<NonNullable<StructuredAgentSessionAdapter['compact']>> {
  const session = requireLiveCodexSession(sessions, input.sessionId)
  // thread/compact/start runs on the thread's settings; Codex replies only after committing these.
  const settings = await installCodexRequestedSettings(
    session,
    { fence: input.fence, executionOptions: input.executionOptions },
    requestTimeoutMs,
    () => sessions.get(input.sessionId) === session,
    false
  )
  if (!settings.ok) {
    return {
      state: 'rejected',
      ...turnEnd.codexDispatchRejection(
        agentSessionFailureFact('providerRejected', { detail: settings.refusal })
      )
    }
  }
  session.translator?.beginCommand(input.command)
  try {
    await session.connection.request(
      'thread/compact/start',
      { threadId: session.threadId },
      { timeoutMs: requestTimeoutMs }
    )
    return { state: 'accepted', providerIdentity: null }
  } catch (error) {
    session.translator?.forgetCommand(input.command.turnId)
    if (isCodexAppServerRequestError(error)) {
      return {
        state: 'rejected',
        ...turnEnd.codexDispatchRejection(
          agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) })
        )
      }
    }
    throw error
  }
}
