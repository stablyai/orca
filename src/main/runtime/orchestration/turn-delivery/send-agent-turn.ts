/** Use the composer's structured send/envelope/waiter or the terminal prompt writer; callers interpret the shared outcome. */

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  agentSessionSendSubmission,
  type AgentSessionQueuedSendReceipt
} from '../../../../shared/agent-session/agent-session-wire'
import {
  AgentSessionRefusalError,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../../shared/orchestration/orchestration-timing-budgets'
import {
  structuredAgentSessionMessageSendMutation,
  type StructuredAgentSessionTargetSelection
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { sendAdmissionSupersededRefusal } from '../../../native-chat/agent-session-journal/journal-send-admission'
import {
  dispatchPreambleSendOptions,
  type DispatchPreambleSendOptions
} from '../workers/launch/worker-dispatch-preamble'
import {
  normalizeSessionDispatchPreamble,
  type ChosenSessionDispatchPreambleFallback,
  type SessionDispatchPreamble
} from '../workers/launch/held-dispatch-preamble'
import type { RuntimeAgentPromptWriteOptions } from '../../terminal/input/agent-prompt-write-options'

/** now steers a running turn; queue holds busy-chat input until its turn ends. */
export type AgentTurnDelivery = 'queue' | 'now'

/** What a structured send reads of the host. */
export type StructuredAgentTurnHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'waitForSendSettlement'
>

export type StructuredSessionTurn = {
  /** Carries its sender as `from`, which the chat shows and no fingerprint covers. */
  body: AgentJournalMessageItem
  /** Reused on a retry, so the host replays its recorded answer instead of sending twice. */
  operationId: string
  expectedRuntimeFence: number
  /** Refuses fresh admission if the conversation's public epoch changed before this write ran. */
  expectedEpoch?: string
  /** Refuses fresh admission if the send would queue or the public cursor moved past this position. */
  immediateAtCursor?: AgentJournalCursor
  steerIntoTurnItemId?: string
  /** No settings were chosen: a steer joins the running turn on that turn's own. */
  steerWithRunningTurnOptions?: true
  queueBehindFailure?: true
  delivery: AgentTurnDelivery
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Host-local admission for an automated send. */
  beforeRun?: () => void
  /** A pure check asked again inside the admission write, right before it commits; throws to refuse. */
  admitting?: () => void
  /** Called once the host admitted it, queued or sent, before waiting for the agent to take it. The
   *  host passes its chat's journal, and awaits this, while the send still holds the chat's lane. */
  admitted?: (journal?: AgentSessionJournal) => void | Promise<void>
  /** A person's text relayed by the host, so recovery keeps it as theirs. */
  personsMessage?: true
}

export type StructuredSessionTurnSend = {
  kind: 'structured-session'
  host: StructuredAgentTurnHost
  sessionId: string
  /** Scopes the host's operation ledger, so one sender's sends cannot exhaust another's budget. */
  callerKey: string
  turn: StructuredSessionTurn
  /** The caller's own readiness budget for the agent to take the message, its start included;
   *  the orchestration readiness timeout by default. */
  budgetMs?: number
  /** Answer at admission, without waiting for the agent to take it: for a caller that keeps a
   *  receipt and reads the turn later. */
  admissionOnly?: true
}

/** Only Dispatch preambles lead with coordinator task text; brief pointers and external messages carry no lead line. */
export type TerminalTurnPurpose =
  | 'dispatch-preamble'
  | 'dispatch-brief-pointer'
  | 'external-message'

/** A terminal has one write: whether a mid-turn prompt waits is the agent TUI's own behaviour. */
export type TerminalTurn = {
  purpose: TerminalTurnPurpose
  body: string
  /** The request id the write's receipt is correlated on. */
  operationId: string
}

/** The writer's opt-in options a terminal turn may carry. */
type TerminalTurnWriteOptions = Pick<
  RuntimeAgentPromptWriteOptions,
  | 'signal'
  | 'onPermission'
  | 'expectedBinding'
  | 'withholdSubmitOnDialog'
  | 'refuseComposerDraft'
  | 'assertContinuation'
  | 'onHeldPromptRetry'
>

/** Method syntax on purpose: the input part's own signature takes the wider write options. */
type TerminalTurnInput<TReceipt> = {
  sendTerminalAgentPrompt(
    handle: string,
    prompt: string,
    options: DispatchPreambleSendOptions & TerminalTurnWriteOptions
  ): Promise<TReceipt>
}

export type TerminalTurnSend<TReceipt> = {
  kind: 'terminal'
  input: TerminalTurnInput<TReceipt>
  handle: string
  turn: TerminalTurn
  /** Runs before each PTY write; throwing refuses it (`createWorkerBriefWriteGuard`). */
  beforeWrite?: DispatchPreambleSendOptions['beforeWrite']
} & TerminalTurnWriteOptions

/** sent may have no proven submission or remain pending; queued reports the host's current draft, including replay settlement. */
export type StructuredSessionTurnOutcome =
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | ({ clientMessageId: string; commandFingerprint: string } & (
      | { kind: 'queued'; queued: AgentSessionQueuedSendReceipt }
      | { kind: 'sent'; submission: AgentJournalSubmission | undefined }
    ))

export function sendAgentTurn(
  send: StructuredSessionTurnSend
): Promise<StructuredSessionTurnOutcome>
export function sendAgentTurn<TReceipt>(send: TerminalTurnSend<TReceipt>): Promise<TReceipt>
export function sendAgentTurn<TReceipt>(
  send: StructuredSessionTurnSend | TerminalTurnSend<TReceipt>
): Promise<StructuredSessionTurnOutcome | TReceipt> {
  switch (send.kind) {
    case 'structured-session':
      return sendStructuredSessionTurn(send)
    case 'terminal':
      // Not async: the caller awaits the input part's own promise.
      return send.input.sendTerminalAgentPrompt(send.handle, send.turn.body, {
        ...terminalTurnOptions(send.turn),
        ...(send.beforeWrite ? { beforeWrite: send.beforeWrite } : {}),
        ...(send.signal ? { signal: send.signal } : {}),
        ...(send.onPermission ? { onPermission: send.onPermission } : {}),
        ...(send.expectedBinding ? { expectedBinding: send.expectedBinding } : {}),
        ...(send.withholdSubmitOnDialog ? { withholdSubmitOnDialog: true } : {}),
        ...(send.refuseComposerDraft ? { refuseComposerDraft: true } : {}),
        ...(send.assertContinuation ? { assertContinuation: send.assertContinuation } : {}),
        ...(send.onHeldPromptRetry ? { onHeldPromptRetry: send.onHeldPromptRetry } : {})
      })
  }
}

function terminalTurnOptions(turn: TerminalTurn): DispatchPreambleSendOptions {
  switch (turn.purpose) {
    case 'dispatch-preamble':
      return dispatchPreambleSendOptions(turn.operationId)
    case 'dispatch-brief-pointer':
    case 'external-message':
      // The writer returning is the whole receipt; the turn is read from hooks, not awaited here.
      return {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: turn.operationId,
        ...(turn.purpose === 'dispatch-brief-pointer' ? { workerBrief: true } : {})
      }
  }
}

async function sendStructuredSessionTurn(
  send: StructuredSessionTurnSend
): Promise<StructuredSessionTurnOutcome> {
  const { turn } = send
  const message = structuredAgentSessionMessageSendMutation({
    sessionId: send.sessionId,
    clientOperationId: turn.operationId,
    expectedRuntimeFence: turn.expectedRuntimeFence,
    body: turn.body,
    delivery: turn.delivery === 'queue' ? 'queue-if-active' : undefined,
    ...(turn.targetSelection ? { targetSelection: turn.targetSelection } : {})
  })
  const result = await send.host.send(
    { callerKey: send.callerKey },
    {
      ...message,
      ...(turn.steerIntoTurnItemId ? { steerIntoTurnItemId: turn.steerIntoTurnItemId } : {}),
      ...(turn.steerWithRunningTurnOptions ? { steerWithRunningTurnOptions: true } : {}),
      ...(turn.queueBehindFailure ? { queueBehindFailure: true } : {}),
      ...(turn.beforeRun ? { beforeRun: turn.beforeRun } : {}),
      ...(turn.admitting ? { admitting: turn.admitting } : {}),
      ...(turn.admitted ? { admitted: turn.admitted } : {}),
      ...(turn.expectedEpoch !== undefined ? { expectedEpoch: turn.expectedEpoch } : {}),
      ...(turn.immediateAtCursor ? { immediateAtCursor: turn.immediateAtCursor } : {}),
      ...(turn.personsMessage ? { personsMessage: turn.personsMessage } : {})
    }
  )
  if (!result.ok) {
    return { kind: 'refused', refusal: result.refusal }
  }
  await turn.admitted?.()
  const admission = {
    clientMessageId: result.value.clientMessageId,
    commandFingerprint: message.envelope.payloadFingerprint
  }
  if ('queued' in result.value) {
    return { kind: 'queued', ...admission, queued: result.value.queued }
  }
  // Admission is not delivery; one caller budget covers startup and settlement, leaving overdue submissions pending.
  const answered = agentSessionSendSubmission(result.value)
  if (answered?.dispatchState !== 'pending' || send.admissionOnly) {
    return { kind: 'sent', ...admission, submission: answered }
  }
  // Wait on the answered id: replayed queued drafts may have dispatched under a new id.
  const settled = await send.host
    .waitForSendSettlement(send.sessionId, answered.clientMessageId, {
      budgetMs: send.budgetMs ?? ORCHESTRATION_READINESS_TIMEOUT_MS
    })
    .catch(() => undefined)
  return {
    kind: 'sent',
    ...admission,
    submission: agentSessionSendSubmission(settled?.value) ?? answered
  }
}

/** Sends a chosen dispatch preamble with its atomic cursor guard, falling back once to the full
 *  preamble if the chat turned busy or moved past the proven cursor before admission. */
export async function sendChosenDispatchPreambleTurn(args: {
  host: StructuredAgentTurnHost
  sessionId: string
  callerKey: string
  budgetMs?: number
  chosen: SessionDispatchPreamble
  from: AgentMessageSource
  delivery: AgentTurnDelivery
  operationId: string
  expectedRuntimeFence: number
  admitting?: () => void
}): Promise<StructuredSessionTurnOutcome> {
  const { text, fallback } = normalizeSessionDispatchPreamble(args.chosen)
  const sendBody = (value: string, held?: ChosenSessionDispatchPreambleFallback) => {
    // A stop, idle release or restart changes the chat's record and writes no journal row, so the
    // cursor guard cannot see it. The short form asks again inside the admission write.
    const admitting = held
      ? () => {
          args.admitting?.()
          if (!held.stillHeld()) {
            throw new AgentSessionRefusalError(sendAdmissionSupersededRefusal())
          }
        }
      : args.admitting
    return sendAgentTurn({
      kind: 'structured-session',
      host: args.host,
      sessionId: args.sessionId,
      callerKey: args.callerKey,
      ...(args.budgetMs === undefined ? {} : { budgetMs: args.budgetMs }),
      turn: {
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: value }],
          from: args.from
        },
        delivery: args.delivery,
        operationId: args.operationId,
        expectedRuntimeFence: args.expectedRuntimeFence,
        ...(held ? { immediateAtCursor: held.cursor } : {}),
        ...(admitting ? { admitting } : {})
      }
    })
  }
  const first = await sendBody(text, fallback)
  if (
    first.kind === 'refused' &&
    fallback &&
    first.refusal.details?.reason === 'continuationSuperseded'
  ) {
    fallback.replaceReceipt()
    return sendBody(fallback.fullText)
  }
  return first
}
