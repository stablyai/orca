// Send a message again whose agent never started, from its saved body. The proof is read to build the
// send and again inside its serialized admission, so of many presses exactly one delivers it.

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { agentSessionSendSubmission } from '#shared/agent-session/agent-session-wire'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import {
  isRetryableRejectedSend,
  type RetryRejectedSendResult
} from '#shared/native-chat/transcript/continuation/native-chat-rejected-send-retry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from '../../../telemetry/client'
import { withdrawMoveCard } from '../host/structured-agent-session-account-move-queue'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS } from '../startup/structured-agent-session-startup-attempt-contract'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'

type RetryHost = Pick<
  StructuredAgentSessionHost,
  'conversation' | 'currentWork' | 'waitForSendSettlement'
> & { deps: Pick<StructuredAgentSessionHost['deps'], 'store'> }
type SendParams = Parameters<StructuredAgentSessionHost['send']>[1]
type Journal = Awaited<ReturnType<StructuredAgentSessionHost['conversation']>>['journal']
type Outcome = Pick<EventProps<'native_chat_start_failure_retry'>, 'outcome' | 'reason'>

const SAMPLE_RATE = 0.01

const FAILURE_REASONS: Partial<Record<string, Outcome['reason']>> = {
  providerStartFailed: 'provider_start_failed',
  startFailed: 'start_failed',
  restartFailed: 'start_failed',
  launchPreparationFailed: 'start_failed',
  hostStopped: 'host_stopped',
  providerExited: 'provider_exited',
  providerRejected: 'provider_rejected',
  notSignedIn: 'not_signed_in'
}

/** Another agent took the chat over since, or is picked to; the message was written for the first. */
function targetChanged(record: AgentSessionRecord, send: AgentJournalSubmission): boolean {
  const target = send.targetSelection?.agent
  const staged = record.stagedTargetSelection?.agent
  return (
    (staged !== undefined && staged !== (target ?? record.provider)) ||
    (target !== record.provider && (record.providerSwitchedAtFence ?? -1) > send.fence)
  )
}

/** The saved message, only while it is still the chat's newest input and nothing runs or waits. */
async function provenRetry(
  host: RetryHost,
  journal: Journal,
  sessionId: string,
  clientMessageId: string
): Promise<{ send: AgentJournalSubmission; body: AgentJournalMessageItem } | null> {
  const { reads } = journal
  const [send, body] = await Promise.all([
    reads.submission(clientMessageId),
    reads.itemBody(agentJournalSubmissionKey(clientMessageId))
  ])
  const record = host.deps.store.getRecord(sessionId)
  const sentAt = send?.acceptedSequence
  if (
    !send ||
    !record ||
    sentAt === undefined ||
    !isRetryableRejectedSend(send, body) ||
    targetChanged(record, send)
  ) {
    return null
  }
  const [{ ordinal }, { count }, floor, turn, nextCard, work] = await Promise.all([
    reads.input({ kind: 'input-ordinal', clientMessageId }),
    reads.input({ kind: 'input-count' }),
    reads.contextFloor(),
    reads.newestTurn(),
    journal.queuedMessages.nextInputCard(false),
    host.currentWork(sessionId)
  ])
  if (
    ordinal !== count - 1 ||
    (floor && floor.sequence >= sentAt) ||
    nextCard ||
    work?.working() ||
    work?.actionablePromptIds().length
  ) {
    return null
  }
  const scope = turn && (await reads.namedTurn(turn.turnId)).scope
  const turnRow = scope && (await reads.item(scope.turnItemId))
  return turnRow && turnRow.sequence > sentAt ? null : { send, body }
}

/** Only files this computer's agent opens itself; one elsewhere is its own computer's to check. */
async function imageMissing(
  store: RetryHost['deps']['store'],
  sessionId: string,
  body: AgentJournalMessageItem
): Promise<boolean> {
  const location = store.getRecord(sessionId)?.location
  if (location?.executionHostId !== store.hostId || location.wslDistro !== null) {
    return false
  }
  const found = await Promise.all(
    body.blocks.map(async (block) =>
      block.type === 'image-ref' && block.path && isAbsolute(block.path)
        ? stat(block.path).then(
            (file) => file.isFile(),
            () => false
          )
        : true
    )
  )
  return found.includes(false)
}

function report(host: RetryHost, sessionId: string, outcome: Outcome): void {
  const provider = host.deps.store.getRecord(sessionId)?.provider
  track('native_chat_start_failure_retry', {
    agent_kind: isTuiAgent(provider) ? tuiAgentToAgentKind(provider) : 'other',
    ...outcome,
    sample_rate: SAMPLE_RATE
  })
}

async function providerOutcome(
  host: RetryHost,
  sessionId: string,
  clientMessageId: string
): Promise<Outcome> {
  const settled = await host
    .waitForSendSettlement(sessionId, clientMessageId, {
      until: 'dispatched',
      budgetMs: STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS
    })
    .catch(() => undefined)
  const send = agentSessionSendSubmission(settled?.value)
  if (send?.dispatchState === 'rejected') {
    const kind = readAgentSessionFailureFact(send.rejection)?.kind
    return { outcome: 'failed', reason: FAILURE_REASONS[kind ?? ''] ?? 'other' }
  }
  return { outcome: send?.dispatchState === 'accepted' ? 'accepted' : 'unknown' }
}

export async function retryRejectedStructuredAgentSessionSend(
  host: RetryHost,
  /** The caller's ordinary personal Send. */
  send: (params: SendParams) => ReturnType<StructuredAgentSessionHost['send']>,
  { sessionId, clientMessageId }: { sessionId: string; clientMessageId: string }
): Promise<RetryRejectedSendResult> {
  const sampled = Math.random() < SAMPLE_RATE
  const answer = (
    result: Omit<RetryRejectedSendResult, 'sessionId'>,
    outcome: Outcome
  ): RetryRejectedSendResult => {
    if (sampled) {
      report(host, sessionId, outcome)
    }
    return { sessionId, ...result }
  }
  const superseded = () => answer({ outcome: 'superseded' }, { outcome: 'superseded' })
  const { journal } = await host.conversation(sessionId)
  const { epoch } = await journal.reads.cursor()
  const proven = await provenRetry(host, journal, sessionId, clientMessageId)
  const record = host.deps.store.getRecord(sessionId)
  if (!proven || !record) {
    return superseded()
  }
  if (await imageMissing(host.deps.store, sessionId, proven.body)) {
    const refusal = refuse(
      'agent_session_operation_invalid',
      { reason: 'attachmentExpired' },
      'An image in this message is no longer on the host, so it was not sent.'
    )
    return answer(
      { outcome: 'refused', refusal },
      { outcome: 'failed', reason: 'attachment_missing' }
    )
  }
  const { options, targetSelection } = proven.send
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: record.lease.runtimeFence,
    body: proven.body,
    ...(targetSelection ? { targetSelection } : options ? { options } : {})
  })
  const id = mutation.envelope.clientOperationId
  try {
    const sent = await send({
      ...mutation,
      userSend: true,
      expectedEpoch: epoch,
      beforeRun: async () => {
        if (!(await provenRetry(host, journal, sessionId, clientMessageId))) {
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (!sent.ok) {
      return sent.refusal.details?.reason === 'continuationSuperseded'
        ? superseded()
        : answer(
            { outcome: 'refused', refusal: sent.refusal },
            { outcome: 'failed', reason: 'refused' }
          )
    }
    // Work that arrived with the admission would leave a card; this press only sends now or not at all.
    if ('queued' in sent.value && (await withdrawMoveCard(journal, id))) {
      return superseded()
    }
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      return superseded()
    }
    if (sampled) {
      report(host, sessionId, { outcome: 'unknown' })
    }
    throw error
  }
  if (sampled) {
    void providerOutcome(host, sessionId, id).then((outcome) => report(host, sessionId, outcome))
  }
  return { sessionId, outcome: 'pending' }
}
