import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { StructuredSendHostParams } from '../delivery/structured-agent-session-send-admission'
import { bindTarget, moving } from '../host/structured-agent-session-account-move-transition'
import { withdrawMoveCard } from '../host/structured-agent-session-account-move-queue'
import type { TurnOutcome } from './structured-agent-session-turns'
import { forgetNativeChatPrompt } from '../../../telemetry/native-chat-prompt-submissions'
import type { RestartAccountCheck } from '../providers/structured-agent-session-adapter'
import { settleRestartSelection } from '../delivery/structured-agent-session-input-readiness'
import { RestartContinuationSupersededError } from '../recovery/structured-agent-session-restart-continuation'
import { captureRestartAccount } from '../../../antigravity/accounts/agy-restart-selection'
import { STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER } from '../recovery/structured-agent-session-restart-resume-wiring'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
// Accept into conversations without provider ownership; delivery starts children after acceptance.

import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type * as Wire from '#shared/agent-session/agent-session-wire'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { agentHostName } from '#shared/agent-launch/catalog/agent-host-name'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { launchSettingsAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentSessionFailureWordsContext } from '#shared/agent-session/failures/agent-session-failure-words'
import { journalOpenRefusal } from '../../agent-session-journal/replay/journal-open-failure'
import {
  structuredAgentSessionAwaitedCommand,
  type StructuredAgentSessionAwaitedCommandJournal
} from './structured-agent-session-command-turn'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { ReadyOperationSelection } from './structured-agent-session-operation-child'
import { operationDidNotRun } from './structured-agent-session-operation-did-not-run'
import { AGENT_SESSION_NOT_ATTACHED } from './structured-agent-session-mutation-refusals'
import type { AgentSessionMutationSessionPreparation } from './structured-agent-session-mutation-admission'
import { agentSessionOperationOutcomeUnknown } from './structured-agent-session-replay-outcome'
import { rewindRefusal } from '../rewind/structured-rewind-refusal'
import { recoverStructuredRewind } from '../rewind/structured-rewind-recovery'
import {
  sameProviderChild,
  structuredAgentSessionConversationFence
} from '../host/structured-agent-session-provider-child'
import { conversationCommandInFlight } from './structured-conversation-command-admission'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export function rewindInDoubt(record: AgentSessionRecord | null | undefined): boolean {
  const phase = record?.rewind?.phase
  return phase === 'prepared' || phase === 'provider-succeeded'
}

export function structuredAgentSessionSendBlock(
  record: AgentSessionRecord | null
): { ok: false; refusal: AgentSessionWireRefusal } | null {
  if (rewindInDoubt(record)) {
    return rewindRefusal('outcome-unknown')
  }
  return null
}

export async function openConversationForWrite(
  openConversation: (sessionId: string) => Promise<StructuredAgentSessionHostSession | null>,
  envelope: Wire.AgentSessionMutationEnvelope,
  logger: StructuredAgentSessionLogger
): Promise<AgentSessionMutationSessionPreparation> {
  let session: StructuredAgentSessionHostSession | null
  try {
    session = await openConversation(envelope.sessionId)
  } catch (error) {
    logger.warn('opening the conversation for a write failed', {
      scope: 'open-for-write',
      sessionId: envelope.sessionId,
      error
    })
    return { ok: false, refusal: journalOpenRefusal(error) }
  }
  if (!session) {
    return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
  }
  return { ok: true }
}

export function openForWrite(
  context: Pick<StructuredAgentSessionMutationContext, 'openConversation' | 'deps'>,
  envelope: Wire.AgentSessionMutationEnvelope
): () => Promise<AgentSessionMutationSessionPreparation> {
  return () => openConversationForWrite(context.openConversation, envelope, context.deps.logger)
}

/** Join existing child close before provider writes; never start a child or reach one refusing input. */
export function openForProviderWrite(
  context: Pick<
    StructuredAgentSessionMutationContext,
    'openConversation' | 'joinChildClose' | 'deps'
  >,
  envelope: Wire.AgentSessionMutationEnvelope
): () => Promise<AgentSessionMutationSessionPreparation> {
  return async () => {
    const opened = await openConversationForWrite(
      context.openConversation,
      envelope,
      context.deps.logger
    )
    return opened.ok ? context.joinChildClose(envelope.sessionId) : opened
  }
}

/** Reconcile rewind on an already-live child; unresolved outcomes retain the existing record. */
async function recoverRewindOnLiveChild(
  context: Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions' | 'publish' | 'now'>,
  sessionId: string
): Promise<void> {
  const journal = context.sessions.get(sessionId)?.journal
  if (!journal) {
    return
  }
  try {
    await recoverStructuredRewind(
      context.deps,
      sessionId,
      journal,
      structuredAgentSessionConversationFence(context.deps.store, sessionId),
      context.deps.adapter
    )
  } catch (error) {
    context.deps.logger.warn('settling a rewind in doubt before a send failed', {
      scope: 'rewind-recovery',
      sessionId,
      error
    })
    return
  }
  context.publish(sessionId, journal)
}

/** Resolve provider-only rewind before fresh acceptance, preserving same-ID retry if refused.
 * Replay only opens for readback, never starts. clearInFlight blocks fresh runs; refusesInRun
 * leaves uncertain-rewind refusal to commands that mint a fresh ID each attempt. */
export function sendPreparation(
  context: Pick<
    StructuredAgentSessionMutationContext,
    'openConversation' | 'deps' | 'sessions' | 'publish' | 'now'
  >,
  envelope: Wire.AgentSessionMutationEnvelope,
  arrival: {
    clearInFlight?: boolean
    refusesInRun?: boolean
    asked?: (ledger: 'admit' | 'replay') => void
    /** Runs on the held lane, before a first run is admitted. */
    refreshHistory?: () => Promise<void>
  } = {},
  selection?: ReadyOperationSelection
): (ledger: 'admit' | 'replay') => Promise<AgentSessionMutationSessionPreparation> {
  return async (ledger) => {
    arrival.asked?.(ledger)
    if (ledger === 'admit' && arrival.clearInFlight) {
      return { ok: false, refusal: conversationCommandInFlight() }
    }
    const opened = await openConversationForWrite(
      context.openConversation,
      envelope,
      context.deps.logger
    )
    if (ledger === 'replay') {
      return opened.ok
        ? opened
        : { ok: false, refusal: agentSessionOperationOutcomeUnknown(envelope.clientOperationId) }
    }
    if (selection?.deadline !== undefined && Date.now() >= selection.deadline) {
      return operationDidNotRun(true)
    }
    if (opened.ok) {
      await arrival.refreshHistory?.()
    }
    const { sessionId } = envelope
    if (!opened.ok || !rewindInDoubt(context.deps.store.getRecord(sessionId))) {
      return opened
    }
    const child = context.sessions.get(sessionId)?.child
    if (
      !selection?.child ||
      !child ||
      child.phase !== 'ready' ||
      child.close ||
      !sameProviderChild(child, selection.child)
    ) {
      return rewindRefusal('outcome-unknown')
    }
    await recoverRewindOnLiveChild(context, sessionId)
    return !arrival.refusesInRun && rewindInDoubt(context.deps.store.getRecord(sessionId))
      ? rewindRefusal('outcome-unknown')
      : opened
  }
}

/** Name the recorded agent and any command a failed start leaves to retry. */
export function structuredAgentSessionFailureWordsContext(
  record: Pick<AgentSessionRecord, 'provider'> | null,
  journal?: StructuredAgentSessionAwaitedCommandJournal
): AgentSessionFailureWordsContext {
  const command = journal && structuredAgentSessionAwaitedCommand(journal)
  return {
    ...(record
      ? {
          agentName: agentHostName(record.provider),
          ...(isTuiAgent(launchSettingsAgent(record.provider)) ? {} : { customAgent: true })
        }
      : {}),
    ...(command ? { command } : {})
  }
}

/** Read only the oldest awaited input body for failed-start wording. */
export async function readStructuredAgentSessionFailureWordsContext(
  record: Pick<AgentSessionRecord, 'provider'> | null,
  journal: AgentSessionJournal | undefined
): Promise<AgentSessionFailureWordsContext> {
  const words = structuredAgentSessionFailureWordsContext(record)
  if (!journal) {
    return words
  }
  const pending = await journal.reads.pendingSubmissions()
  const oldest = pending.reduce<(typeof pending)[number] | undefined>(
    (prior, entry) =>
      !prior || (entry.acceptedSequence ?? 0) < (prior.acceptedSequence ?? 0) ? entry : prior,
    undefined
  )
  const body =
    oldest && (await journal.reads.itemBody(agentJournalSubmissionKey(oldest.clientMessageId)))
  return body?.kind === 'message' && body.command?.name === 'compact'
    ? { ...words, command: 'compact' }
    : words
}

export type HostAccountOptions = StructuredSendHostParams & {
  restartAccount?: RestartAccountCheck
  targetAccount?: TargetAccount
  continuation?: true
  /** Awaited while the send holds the chat's lane, so nothing queued there is sent before it ends. */
  admitted?: (journal?: AgentSessionJournal) => void | Promise<void>
  usageLimitContinuationOfTurnItemId?: string
}

export async function finishHostSend(
  context: StructuredAgentSessionMutationContext,
  ctx: { sessionId: string; journal: AgentSessionJournal },
  params: HostAccountOptions & { envelope: Wire.AgentSessionMutationEnvelope },
  send: () => Promise<TurnOutcome<Wire.AgentSessionSendResult>>
) {
  const id = params.envelope.clientOperationId
  const move = params.targetAccount && params.continuation
  const forget = () => {
    forgetNativeChatPrompt(ctx.journal, id)
    settleRestartSelection(context.sessions.get(ctx.sessionId), id)
  }
  try {
    const sent = await send()
    if (sent.ok) {
      if (!move) {
        moving.get(ctx.journal)?.send('queued' in sent.value)
      } else if ('queued' in sent.value) {
        throw new RestartContinuationSupersededError()
      }
      await params.admitted?.(ctx.journal)
    } else {
      forget()
    }
    return sent
  } catch (error) {
    const submission = await ctx.journal.reads.submission(id)
    const queued = await ctx.journal.queuedMessages.get(id)
    if (!submission && (!queued || (move && (await withdrawMoveCard(ctx.journal, id))))) {
      forget()
    }
    throw error
  }
}

export async function beforeSend(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  params: HostAccountOptions & {
    envelope: Wire.AgentSessionMutationEnvelope
    beforeRun?: () => void | Promise<void>
  },
  caller: string
) {
  const blocked = structuredAgentSessionSendBlock(record)
  if (blocked) {
    return blocked
  }
  const quota =
    caller === 'trusted-local:usage-limit-continue' && params.usageLimitContinuationOfTurnItemId
  const restart =
    params.continuation && caller === STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER
  const target = params.targetAccount
  const session =
    record && (target || (restart && record.provider === 'antigravity'))
      ? context.sessions.get(record.sessionId)
      : undefined
  if (
    target &&
    (!session ||
      params.restartAccount ||
      !params.expectedContinuationLaunch ||
      (record?.provider !== 'claude' && record?.provider !== 'codex') ||
      record.location.wslDistro !== null ||
      !(restart || quota))
  ) {
    throw new RestartContinuationSupersededError()
  }
  const current = session && !target && (params.restartAccount ?? captureRestartAccount())
  if (session?.restartSelection) {
    const { messageId, cardId } = session.restartSelection
    const card = await session.journal.queuedMessages.get(cardId ?? messageId)
    const previous = await session.journal.reads.submission(card?.consumedAs ?? messageId)
    if (card?.state === 'waiting' || previous?.dispatchState === 'pending') {
      throw new RestartContinuationSupersededError()
    }
  }
  await params.beforeRun?.()
  if (session && target) {
    if (!target.current() || context.sessions.get(params.envelope.sessionId) !== session) {
      throw new RestartContinuationSupersededError()
    }
    session.restartSelection = {
      messageId: params.envelope.clientOperationId,
      ...bindTarget(session, target)
    }
  } else if (session && current) {
    session.restartSelection = { messageId: params.envelope.clientOperationId, current }
  }
  return null
}
