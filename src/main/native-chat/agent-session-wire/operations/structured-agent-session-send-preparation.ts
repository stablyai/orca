import { forgetNativeChatPrompt } from '../../../telemetry/native-chat-prompt-submissions'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  beginChatSwitch,
  noteChatSwitchNotAdmitted
} from '../../../telemetry/native-chat-switch-outcome'
import type { RestartAccountCheck } from '../providers/structured-agent-session-adapter'
import { settleRestartSelection } from '../delivery/structured-agent-session-input-readiness'
import { RestartContinuationSupersededError } from '../recovery/structured-agent-session-restart-continuation'
import { captureRestartAccount } from '../../../antigravity/agy-restart-selection'
import { STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER } from '../recovery/structured-agent-session-restart-resume-wiring'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
// Accept into conversations without provider ownership; delivery starts children after acceptance.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentSessionFailureWordsContext } from '../../../../shared/agent-session/failures/agent-session-failure-words'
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
  envelope: AgentSessionMutationEnvelope,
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
  envelope: AgentSessionMutationEnvelope
): () => Promise<AgentSessionMutationSessionPreparation> {
  return () => openConversationForWrite(context.openConversation, envelope, context.deps.logger)
}

/** Join existing child close before provider writes; never start a child or reach one refusing input. */
export function openForProviderWrite(
  context: Pick<
    StructuredAgentSessionMutationContext,
    'openConversation' | 'joinChildClose' | 'deps'
  >,
  envelope: AgentSessionMutationEnvelope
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
  envelope: AgentSessionMutationEnvelope,
  arrival: { clearInFlight?: boolean; refusesInRun?: boolean } = {},
  selection?: ReadyOperationSelection
): (ledger: 'admit' | 'replay') => Promise<AgentSessionMutationSessionPreparation> {
  return async (ledger) => {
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
    ...(record && isTuiAgent(record.provider)
      ? { agentName: TUI_AGENT_DISPLAY_NAMES[record.provider] }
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

/** The journal never took this send. */
export function forgetUnadmittedSend(
  context: Pick<StructuredAgentSessionMutationContext, 'sessions'>,
  ctx: { sessionId: string; journal: AgentSessionJournal },
  id: string
): void {
  forgetNativeChatPrompt(ctx.journal, id)
  noteChatSwitchNotAdmitted(id)
  settleRestartSelection(context.sessions.get(ctx.sessionId), id)
}

export async function beforeSend(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  params: {
    continuation?: true
    restartAccount?: RestartAccountCheck
    envelope: AgentSessionMutationEnvelope
    body?: { command?: unknown }
    userSend?: true
    targetSelection?: { agent: string }
    beforeRun?: () => void | Promise<void>
  },
  caller: StructuredAgentSessionCaller
) {
  const blocked = structuredAgentSessionSendBlock(record)
  if (blocked) {
    return blocked
  }
  const session =
    params.continuation &&
    caller.callerKey === STRUCTURED_AGENT_SESSION_RESTART_CONTINUATION_CALLER &&
    record?.provider === 'antigravity'
      ? context.sessions.get(record.sessionId)
      : undefined
  const current = session && (params.restartAccount ?? captureRestartAccount())
  if (session?.restartSelection) {
    const { messageId, cardId } = session.restartSelection
    const card = await session.journal.queuedMessages.get(cardId ?? messageId)
    const previous = await session.journal.reads.submission(card?.consumedAs ?? messageId)
    if (card?.state === 'waiting' || previous?.dispatchState === 'pending') {
      throw new RestartContinuationSupersededError()
    }
  }
  await params.beforeRun?.()
  if (session && current) {
    session.restartSelection = { messageId: params.envelope.clientOperationId, current }
  }
  if (params.userSend && !params.body?.command) {
    const { clientOperationId } = params.envelope
    beginChatSwitch(record, caller, clientOperationId, params.targetSelection?.agent)
  }
  return null
}
