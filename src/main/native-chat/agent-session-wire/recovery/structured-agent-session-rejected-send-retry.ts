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
import { START_FAILURE_RETRY_REASONS } from '#shared/telemetry/schemas/telemetry-native-feature-event-schemas'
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
type Send = (
  params: Parameters<StructuredAgentSessionHost['send']>[1]
) => ReturnType<StructuredAgentSessionHost['send']>
type SentAgain = Omit<RetryRejectedSendResult, 'sessionId'> & { sentAs?: string }
type Journal = Awaited<ReturnType<StructuredAgentSessionHost['conversation']>>['journal']
type Outcome = Pick<EventProps<'native_chat_start_failure_retry'>, 'outcome' | 'reason'>

const SAMPLE_RATE = 0.01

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
  const paths = body.blocks.flatMap((block) =>
    block.type === 'image-ref' && block.path && isAbsolute(block.path) ? [block.path] : []
  )
  const files = await Promise.all(paths.map((path) => stat(path).catch(() => null)))
  return files.some((file) => !file?.isFile())
}

async function reportOutcome(
  host: RetryHost,
  sessionId: string,
  { outcome, refusal, sentAs }: SentAgain | { outcome: 'unknown'; refusal?: never; sentAs?: never }
): Promise<void> {
  let props: Outcome = { outcome: outcome === 'superseded' ? outcome : 'unknown' }
  if (outcome === 'refused') {
    const gone = refusal?.details?.reason === 'attachmentExpired'
    props = { outcome: 'failed', reason: gone ? 'attachmentMissing' : 'refused' }
  } else if (sentAs) {
    const settled = await host
      .waitForSendSettlement(sessionId, sentAs, {
        until: 'dispatched',
        budgetMs: STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS
      })
      .catch(() => undefined)
    const send = agentSessionSendSubmission(settled?.value)
    if (send?.dispatchState === 'rejected') {
      const kind = readAgentSessionFailureFact(send.rejection)?.kind
      const reason = START_FAILURE_RETRY_REASONS.find((known) => known === kind) ?? 'other'
      props = { outcome: 'failed', reason }
    } else if (send?.dispatchState === 'accepted') {
      props = { outcome: 'accepted' }
    }
  }
  const provider = host.deps.store.getRecord(sessionId)?.provider
  const agent_kind = isTuiAgent(provider) ? tuiAgentToAgentKind(provider) : 'other'
  track('native_chat_start_failure_retry', { agent_kind, ...props, sample_rate: SAMPLE_RATE })
}

async function sendAgain(
  host: RetryHost,
  send: Send,
  sessionId: string,
  clientMessageId: string
): Promise<SentAgain> {
  const { journal } = await host.conversation(sessionId)
  const { epoch } = await journal.reads.cursor()
  const proven = await provenRetry(host, journal, sessionId, clientMessageId)
  const record = host.deps.store.getRecord(sessionId)
  if (!proven || !record) {
    return { outcome: 'superseded' }
  }
  if (await imageMissing(host.deps.store, sessionId, proven.body)) {
    const refusal = refuse(
      'agent_session_operation_invalid',
      { reason: 'attachmentExpired' },
      'An image in this message is no longer on the host, so it was not sent.'
    )
    return { outcome: 'refused', refusal }
  }
  const { options, targetSelection } = proven.send
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: record.lease.runtimeFence,
    body: proven.body,
    ...(targetSelection ? { targetSelection } : options ? { options } : {})
  })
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
      ? { outcome: 'superseded' }
      : { outcome: 'refused', refusal: sent.refusal }
  }
  const sentAs = mutation.envelope.clientOperationId
  // Work that arrived with the admission would leave a card; a press sends now or not at all.
  return 'queued' in sent.value && (await withdrawMoveCard(journal, sentAs))
    ? { outcome: 'superseded' }
    : { outcome: 'pending', sentAs }
}

export async function retryRejectedStructuredAgentSessionSend(
  host: RetryHost,
  /** The caller's ordinary personal Send. */
  send: Send,
  { sessionId, clientMessageId }: { sessionId: string; clientMessageId: string }
): Promise<RetryRejectedSendResult> {
  const report = (answer: Parameters<typeof reportOutcome>[2]): void => {
    if (Math.random() < SAMPLE_RATE) {
      void reportOutcome(host, sessionId, answer)
    }
  }
  const answer = await sendAgain(host, send, sessionId, clientMessageId).catch(
    (error: unknown): SentAgain => {
      if (error instanceof RestartContinuationSupersededError) {
        return { outcome: 'superseded' }
      }
      report({ outcome: 'unknown' })
      throw error
    }
  )
  report(answer)
  const { outcome, refusal } = answer
  return { sessionId, outcome, ...(refusal ? { refusal } : {}) }
}
