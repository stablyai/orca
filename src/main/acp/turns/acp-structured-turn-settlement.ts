import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalNotAnswered } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionCommandRun } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import type { AcpPromptRequestObserver } from '../protocol/acp-prompt-request'
import {
  AcpAuthRequiredError,
  AcpCompactionExitUnprovenError,
  type AcpAgentError
} from '../transport/acp-errors'
import { acpCompactPrompt } from './acp-compaction-turn'
import { settleAcpAgentPromptError } from './acp-agent-prompt-error'
import { acpPromptErrorDetail, acpPromptRejection } from './acp-prompt-failure'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

export type AcpInFlightTurn = {
  send: AcpTurnSend
  /** Opens this prompt's turn once, just before its first wire prompt after any wait for room. */
  atSend?: () => void
  /** Written to the wire; prevents a concurrent steer from overtaking the active prompt. */
  sent: boolean
  /** Sent while the agent ran a turn of its own, whose reports then prove nothing of this one. */
  overAgentTurn?: boolean
  /** Buffered: a steer answered before the active prompt yields, or an active prompt answered while
   *  its reply still streams ahead of a steer. */
  settled?: { ok: true; result: PromptResponse } | { ok: false; error: unknown }
}

export type AcpTurnSettlementSink = {
  accept: (
    clientMessageId: string,
    joined?: AgentJournalItemIdentity,
    notAnswered?: AgentJournalNotAnswered
  ) => void
  reject: (clientMessageId: string, fact: SubmissionRejectionFact, unrun?: true) => void
  unknown: (clientMessageId: string, reason: string) => void
}

export function openAcpPromptTurn(
  lane: AcpStructuredTurnsDeps['lane'],
  entry: AcpInFlightTurn
): { promptId: string } {
  const { send } = entry
  entry.overAgentTurn = lane.openTurnId !== null
  lane.agentTurn.end()
  const opened = lane.translator.openPrompt(send.clientMessageId, send.requestedAt)
  lane.apply(opened.events)
  return opened
}

/** Opens the prompt turn once, just before its first wire prompt after any wait for room. */
export function openAcpPromptTurnOnce(
  lane: AcpStructuredTurnsDeps['lane'],
  entry: AcpInFlightTurn
): () => void {
  let opened = false
  return () => {
    if (opened) {
      return
    }
    opened = true
    openAcpPromptTurn(lane, entry)
  }
}

export type AcpEarlierPromptAnswer = (
  received?: (response: PromptResponse) => void,
  rejected?: (error: unknown) => void
) => Promise<PromptResponse>

/** Accepts a prompt `promptTaken` holds back once an update proves the agent took it. */
function watchPromptTaken(
  { connection, dialect, lane }: Pick<AcpStructuredTurnsDeps, 'connection' | 'dialect' | 'lane'>,
  entry: AcpInFlightTurn
): void {
  const { promptTaken } = dialect ?? {}
  if (!promptTaken) {
    return
  }
  let ownTurnEnded = false
  lane.translator.beforeUpdate = (update) => {
    const retry = connection.promptRetry
    ownTurnEnded ||= entry.sent === true && !!update && dialect?.agentPhase?.(update) === 'ended'
    // Under a turn of the agent's own, an update before its end or a refusal may be that turn's.
    const unproven =
      retry === 'waiting' || (entry.overAgentTurn === true && !ownTurnEnded && retry !== 'sent')
    if (entry.sent && !unproven && update && promptTaken(update)) {
      lane.apply(lane.translator.prompts.take(entry.send.clientMessageId))
    }
  }
}

export function sendAcpTurnPrompt(
  deps: Pick<AcpStructuredTurnsDeps, 'connection' | 'dialect' | 'lane'>,
  entry: AcpInFlightTurn,
  promptId: string,
  handlers: {
    onResult: (result: PromptResponse) => void
    onError: (error: unknown) => void
    busyObserver?: AcpPromptRequestObserver
  },
  earlier?: AcpEarlierPromptAnswer
): void {
  const { busyObserver } = handlers
  const observer = entry.atSend ? { ...busyObserver, onBeforeSend: entry.atSend } : busyObserver
  const meta = deps.lane.translator.injectsPromptIdentity
    ? { promptId, requestId: promptId }
    : undefined
  let settled = false
  const once =
    <T>(handle: (answer: T) => void) =>
    (answer: T): void => {
      if (settled) {
        return
      }
      settled = true
      try {
        // This prompt answered first, so text held for a hidden command's reply was its own.
        deps.lane.translator.context.hidden.release()
      } finally {
        handle(answer)
      }
    }
  watchPromptTaken(deps, entry)
  const onResult = once(handlers.onResult)
  const onError = once(handlers.onError)
  if (!earlier) {
    deps.lane.translator.context.hidden.makeWay()
  }
  // Overlapping prompts settle and promote in wire frame order; single-prompt dialects keep async settlement.
  const answered = earlier
    ? deps.dialect?.promptSteers
      ? earlier(onResult, onError)
      : earlier()
    : deps.dialect?.promptSteers
      ? deps.connection.prompt(entry.send.prompt, meta, onResult, onError, observer)
      : deps.connection.prompt(entry.send.prompt, meta, undefined, undefined, observer)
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
  begin: (send: AcpTurnSend, promptId: string) => void,
  beforeSend?: () => void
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
  beforeSend?.()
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
    lane.apply(opened.events)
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
  const dialect = deps.dialect ?? GENERIC_ACP_DIALECT
  const detail = acpPromptErrorDetail(dialect, error)
  const signedOut = deps.lane.translator.authenticationRequired(error)
  const noModel = deps.modelRefusal?.(error)
  const predictionDenied =
    !signedOut && !noModel && dialect.promptFailure?.(error, 0)?.predictionPermissionDenied === true
  sink.reject(
    clientMessageId,
    acpPromptRejection(detail, signedOut, noModel, dialect.signInAccount, predictionDenied)
  )
}

export function settleAcpActiveAgentFailure(
  deps: Pick<AcpStructuredTurnsDeps, 'dialect' | 'lane' | 'modelRefusal' | 'now'>,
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
  return error instanceof AcpCompactionExitUnprovenError || lane.translator.sessionLost(error)
    ? error
    : undefined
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
  deps: Pick<AcpStructuredTurnsDeps, 'connection' | 'dialect' | 'lane' | 'modelRefusal' | 'now'>,
  sink: AcpTurnSettlementSink,
  inFlight: {
    active: AcpInFlightTurn | null
    steering: readonly AcpInFlightTurn[]
    steerStop: AgentJournalNotAnswered | undefined
  },
  reason: string,
  cause: Error | undefined
): void {
  const entries = [
    ...(inFlight.active ? [{ entry: inFlight.active, opened: true }] : []),
    ...inFlight.steering.map((entry) => ({ entry, opened: false }))
  ]
  for (const { entry, opened } of entries) {
    const { send } = entry
    if (entry.settled?.ok) {
      sink.accept(send.clientMessageId, undefined, opened ? undefined : inFlight.steerStop)
    } else if (cause instanceof AcpAuthRequiredError) {
      if (opened) {
        settleAcpActiveAgentFailure(deps, sink, send, cause)
      } else {
        rejectAcpPreOpenSend(deps, sink, send.clientMessageId, cause)
      }
    } else if (opened && deps.dialect?.promptTaken && deps.connection.promptRetry === 'waiting') {
      // Still waiting for room, it was never taken: it waits as a send a Stop withdrew.
      deps.lane.translator.prompts.take(send.clientMessageId)
      sink.reject(
        send.clientMessageId,
        agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
        true
      )
    } else {
      sink.unknown(send.clientMessageId, reason)
    }
  }
}
