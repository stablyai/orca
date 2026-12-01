import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { isCodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'
import { providerDiagnosticOf } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { CODEX_STOP_GRACE_MS } from './codex-request-end-wait'

/** -32600 covers inactive turns and invalid/uninitialized requests; -32603 means interrupt submission failed. */
function isCodexTurnNotRunningRefusal(error: unknown): boolean {
  return isCodexAppServerRequestError(error) && error.code === -32600
}

function waitOutcomeWithTimeout(
  pending: Promise<AgentSessionCancelOutcome | undefined>,
  timeoutMs: number
): Promise<AgentSessionCancelOutcome> {
  if (!Number.isFinite(timeoutMs)) {
    return pending.then(
      (outcome) => outcome ?? { cancelled: false, refusal: { turnMayOpen: true } }
    )
  }
  return new Promise<AgentSessionCancelOutcome>((resolve) => {
    const timer = setTimeout(
      () => resolve({ cancelled: false, refusal: { turnMayOpen: true } }),
      timeoutMs
    )
    timer.unref?.()
    void pending.then((outcome) => {
      clearTimeout(timer)
      resolve(outcome ?? { cancelled: false, refusal: { turnMayOpen: true } })
    })
  })
}

/** Interrupt acknowledgement confirms the turn stopped; background terminals end with the session. */
export async function interruptCodexTurn(input: {
  session: CodexSession
  threadId: string
  turnId: string
  requestTimeoutMs?: number
  stoppedAt?: number
  fromSilentTurnWatch?: true
  onConfirmed?: () => CodexJournalTranslationAdmission
}): Promise<AgentSessionCancelOutcome> {
  const { session, threadId, turnId } = input
  const remaining =
    input.stoppedAt === undefined ? Infinity : input.stoppedAt + CODEX_STOP_GRACE_MS - Date.now()
  if (remaining <= 0) {
    return { cancelled: false, refusal: { turnMayOpen: true } }
  }
  const timeoutMs = Math.min(input.requestTimeoutMs ?? Infinity, remaining)
  const explicitPrimaryStop = threadId === session.threadId && !input.fromSilentTurnWatch
  const inFlight = explicitPrimaryStop
    ? (session.silentTurnWatch?.noteExplicitStop(turnId) ?? null)
    : null
  if (inFlight) {
    const shared = await waitOutcomeWithTimeout(inFlight, timeoutMs)
    if (!shared.cancelled) {
      if (!shared.refusal?.turnNotRunning) {
        session.silentTurnWatch?.resumeAfterFailedStop(turnId)
      }
      return shared
    }
    const promptAdmission = input.onConfirmed?.()
    if (promptAdmission && !promptAdmission.accepted) {
      throw new Error(
        `Codex prompt cancellation lifecycle was not admitted (${promptAdmission.reason})`
      )
    }
    return { cancelled: true }
  }
  try {
    await session.connection.request(
      'turn/interrupt',
      { threadId, turnId },
      { timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : undefined }
    )
  } catch (error) {
    if (!isCodexAppServerRequestError(error) && !isCodexAppServerUnsupportedError(error)) {
      if (explicitPrimaryStop) {
        session.silentTurnWatch?.resumeAfterFailedStop(turnId)
      }
      throw error
    }
    const detail = providerDiagnosticOf(error)
    const turnNotRunning = isCodexTurnNotRunningRefusal(error)
    if (explicitPrimaryStop && !turnNotRunning) {
      session.silentTurnWatch?.resumeAfterFailedStop(turnId)
    }
    return {
      cancelled: false,
      refusal: {
        ...(detail ? { detail } : {}),
        ...(turnNotRunning ? { turnNotRunning: true } : {})
      }
    }
  }
  if (threadId === session.threadId) {
    if (!session.activeTurnIds || session.activeTurnIds.has(turnId)) {
      session.abortedTurnIds?.add(turnId)
    }
    if (!session.dispatchEchoes.hasOpened(threadId, turnId)) {
      session.dispatchEchoes.endTurn(threadId, turnId, { status: 'interrupted' })
    }
  }
  const promptAdmission = input.onConfirmed?.()
  if (promptAdmission && !promptAdmission.accepted) {
    throw new Error(
      `Codex prompt cancellation lifecycle was not admitted (${promptAdmission.reason})`
    )
  }
  return { cancelled: true }
}
