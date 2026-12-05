import type { SubmissionRejectionFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { isStructuredAgentSessionCommandTurnId } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import type { StructuredAgentSessionCommandRun } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { AcpAuthRequiredError, type AcpAgentError } from '../transport/acp-errors'
import { acpCompactPrompt } from './acp-compaction-turn'
import { settleAcpAgentPromptError } from './acp-agent-prompt-error'
import { acpPromptErrorDetail, acpPromptRejection } from './acp-prompt-failure'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

export type AcpInFlightTurn = {
  send: AcpTurnSend
  /** Written to the wire; prevents a concurrent steer from overtaking the active prompt. */
  sent: boolean
  /** Buffered if a concurrent steer settles before the active prompt yields. */
  settled?: { ok: true; result: PromptResponse } | { ok: false; error: unknown }
}

export type AcpTurnSettlementSink = {
  accept: (clientMessageId: string) => void
  reject: (clientMessageId: string, fact: SubmissionRejectionFact) => void
  unknown: (clientMessageId: string, reason: string) => void
}

export function openAcpPromptTurn(
  lane: AcpStructuredTurnsDeps['lane'],
  send: AcpTurnSend
): { promptId: string } {
  lane.agentTurn.end()
  const opened = lane.translator.openPrompt(send.clientMessageId, send.requestedAt)
  lane.apply(opened.events)
  return opened
}

export type AcpEarlierPromptAnswer = (
  received?: (result: PromptResponse) => void,
  rejected?: (error: unknown) => void
) => Promise<PromptResponse>

export function sendAcpTurnPrompt(
  deps: Pick<AcpStructuredTurnsDeps, 'connection' | 'dialect' | 'lane'>,
  entry: AcpInFlightTurn,
  promptId: string,
  handlers: {
    onResult: (result: PromptResponse) => void
    onError: (error: unknown) => void
  },
  earlier?: AcpEarlierPromptAnswer | Promise<PromptResponse>
): void {
  const meta = deps.lane.translator.injectsPromptIdentity
    ? { promptId, requestId: promptId }
    : undefined
  let settled = false
  const onResult = (result: PromptResponse): void => {
    if (settled) {
      return
    }
    settled = true
    handlers.onResult(result)
  }
  const onError = (error: unknown): void => {
    if (settled) {
      return
    }
    settled = true
    handlers.onError(error)
  }
  const tracking = {
    clientMessageId: entry.send.clientMessageId,
    ...(isStructuredAgentSessionCommandTurnId(promptId) ? { commandTurnId: promptId } : {})
  }
  // Overlapping prompts settle and promote in wire frame order; single-prompt dialects keep async settlement.
  const answered =
    typeof earlier === 'function'
      ? earlier(onResult, onError)
      : (earlier ??
        (deps.dialect?.promptSteers
          ? deps.connection.prompt(entry.send.prompt, meta, onResult, onError, tracking)
          : deps.connection.prompt(entry.send.prompt, meta, undefined, undefined, tracking)))
  entry.sent = true
  answered.then(onResult, onError)
}

export function interruptAcpUnpromptedTurn(
  deps: Pick<AcpStructuredTurnsDeps, 'connection' | 'lane' | 'withdrawRequests'>
): void {
  if (deps.lane.openTurnId !== null && !deps.lane.agentTurn.endUnasked()) {
    deps.withdrawRequests()
    void deps.connection.cancel().catch(() => undefined)
    deps.lane.agentTurn.end('cancelled')
  }
}

export async function runAcpCompactTurn(
  deps: Pick<AcpStructuredTurnsDeps, 'agentName' | 'compactCommand' | 'dialect' | 'lane' | 'now'>,
  command: StructuredAgentSessionCommandRun,
  isBusy: () => boolean,
  begin: (send: AcpTurnSend, promptId: string) => void
): Promise<void> {
  if (isBusy()) {
    throw new Error(`${deps.agentName} is still working`)
  }
  const { lane } = deps
  const agentTurn = lane.openTurnId
  // A backed-up journal admits the agent turn's end later; adopt the command after it.
  if (lane.agentTurn.end() && agentTurn !== null) {
    await lane.whenTurnLeaves(agentTurn)
    if (isBusy()) {
      throw new Error(`${deps.agentName} is still working`)
    }
  }
  const send: AcpTurnSend = {
    clientMessageId: command.clientMessageId,
    prompt: acpCompactPrompt(
      command.instructions,
      deps.compactCommand ?? deps.dialect?.compactCommand
    ),
    requestedAt: deps.now()
  }
  lane.beginCommand(command)
  try {
    const opened = lane.translator.openPrompt(
      send.clientMessageId,
      send.requestedAt,
      command.turnId
    )
    begin(send, opened.promptId)
  } catch (error) {
    lane.forgetCommand(command.turnId)
    throw error
  }
}

export function rejectAcpPreOpenSend(
  deps: Pick<AcpStructuredTurnsDeps, 'dialect' | 'lane' | 'modelRefusal'>,
  sink: Pick<AcpTurnSettlementSink, 'reject'>,
  clientMessageId: string,
  error: AcpAgentError
): void {
  const detail = acpPromptErrorDetail(deps.dialect ?? GENERIC_ACP_DIALECT, error)
  const signedOut = deps.lane.translator.authenticationRequired(error)
  const noModel = deps.modelRefusal?.(error)
  sink.reject(clientMessageId, acpPromptRejection(detail, signedOut, noModel))
}

export function settleAcpActiveAgentFailure(
  deps: Pick<AcpStructuredTurnsDeps, 'lane' | 'modelRefusal' | 'now'>,
  sink: Pick<AcpTurnSettlementSink, 'accept' | 'reject'>,
  send: AcpTurnSend,
  error: AcpAgentError
): Error | undefined {
  const { lane } = deps
  const settled = settleAcpAgentPromptError(deps, send.clientMessageId, error)
  if ('rejection' in settled) {
    sink.reject(send.clientMessageId, settled.rejection)
  } else {
    lane.apply(settled.events)
    if (send.adopted) {
      sink.accept(send.clientMessageId)
    }
  }
  return lane.translator.sessionLost(error) ? error : undefined
}

export function settleAcpUnexpectedError(
  deps: Pick<AcpStructuredTurnsDeps, 'lane' | 'now'>,
  clientMessageId: string,
  error: unknown
): void {
  const cause = error instanceof Error ? error : new Error(String(error))
  deps.lane.apply(deps.lane.translator.promptFailed(clientMessageId, cause, deps.now()))
}

export function settleAcpEndedTurns(
  deps: Pick<AcpStructuredTurnsDeps, 'dialect' | 'lane' | 'modelRefusal' | 'now'>,
  sink: AcpTurnSettlementSink,
  inFlight: { active: AcpInFlightTurn | null; steering: AcpInFlightTurn | null },
  reason: string,
  cause: Error | undefined
): void {
  const entries = [
    ...(inFlight.active ? [{ entry: inFlight.active, opened: true }] : []),
    ...(inFlight.steering ? [{ entry: inFlight.steering, opened: false }] : [])
  ]
  for (const { entry, opened } of entries) {
    const { send } = entry
    if (!opened && entry.settled?.ok) {
      sink.accept(send.clientMessageId)
    } else if (cause instanceof AcpAuthRequiredError) {
      if (opened) {
        settleAcpActiveAgentFailure(deps, sink, send, cause)
      } else {
        rejectAcpPreOpenSend(deps, sink, send.clientMessageId, cause)
      }
    } else {
      sink.unknown(send.clientMessageId, reason)
    }
  }
}
