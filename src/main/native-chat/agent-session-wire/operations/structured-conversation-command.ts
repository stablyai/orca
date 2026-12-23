import { agentSessionOperationOutcomeUnknown } from './structured-agent-session-replay-outcome'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { neverThrowingStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type {
  AgentSessionConversationCommand,
  AgentSessionConversationCommandResult
} from '../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import { admitAndRunAgentSessionMutation } from './structured-agent-session-mutation-admission'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { sendPreparation } from './structured-agent-session-send-preparation'
import { runAfterRewindStart } from './structured-agent-session-ready-operation'

import type { ReadyOperationSelection } from './structured-agent-session-operation-child'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { conversationCommandBlocked } from './structured-conversation-command-admission'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentSessionFailureWordsContext
} from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  contextIdForClear,
  providerContextBoundaryForClear,
  type AgentSessionConversationClear
} from '../../../runtime/agent-session/records/agent-session-conversation-command-record'

export function conversationCommandFailure(
  failure: AgentSessionFailureFact | undefined,
  context: AgentSessionFailureWordsContext = {}
) {
  if (!failure) {
    return {}
  }
  const words = agentSessionFailureWords(failure, { ...context, surface: 'row' })
  return { error: words.text, failure: words.failure }
}

export type ConversationCommandParams = {
  envelope: AgentSessionMutationEnvelope
  command: AgentSessionConversationCommand
  /** /compact only: free text that steers the summary. */
  instructions?: string
  /** Only /compact queues: the drain delivers provider messages; /clear needs host-side execution. */
  delivery?: 'queue-if-active'
  userSend?: true
  /** /compact only: Orca compacts an idle chat on its own. */
  idle?: true
}
export async function runStructuredConversationCommand(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: ConversationCommandParams
): Promise<AgentSessionMutationResult<AgentSessionConversationCommandResult>> {
  const result = await runAfterRewindStart(
    context,
    caller.callerKey,
    params.envelope,
    { method: 'agentSession.conversationCommand', fields: { command: params.command } },
    (selection) => clearUnderSerialize(context, caller, params, selection)
  )
  if (!result.ok || params.command !== 'new') {
    return result
  }
  // Start ACP session/new now, without a synthetic prompt. Startup settles outside serialization.
  const { sessionId, clientOperationId } = params.envelope
  const start = await context.serialize(sessionId, async () => {
    const record = context.deps.store.getRecord(sessionId)
    if (
      record?.provider !== 'omp' ||
      record.providerContextBoundary?.operationId !==
        contextIdForClear(caller.callerKey, clientOperationId)
    ) {
      return null
    }
    // A start can already have linked its handle while its outcome is still pending.
    const flight = context.startFlights.get(sessionId)
    if (flight) {
      return { outcome: flight.outcome }
    }
    if (record.providerHandleChain.length) {
      return null
    }
    return context.claimAgent(sessionId, caller.callerKey)
  })
  const started = await start?.outcome
  const value = { ...result.value, command: params.command }
  return started && !started.ok
    ? {
        ...result,
        value: {
          command: params.command,
          state: 'completed',
          error: `Context cleared, but OMP could not start a new session. ${started.refusal.message}`
        }
      }
    : { ...result, value }
}

async function clearUnderSerialize(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: ConversationCommandParams,
  selection: ReadyOperationSelection
): Promise<AgentSessionMutationResult<AgentSessionConversationCommandResult>> {
  const { envelope, command } = params
  const { sessionId, clientOperationId } = envelope
  const store = context.deps.store
  const matching = () => {
    const record = store.getConversation(sessionId)?.conversationCommand
    return record?.operationId === clientOperationId && record.callerKey === caller.callerKey
      ? record
      : null
  }
  let clear: AgentSessionConversationClear | null = null
  const result = await admitAndRunAgentSessionMutation({
    store,
    adapter: context.deps.adapter,
    agents: context.deps.agents,
    logger: context.deps.logger,
    callerKey: caller.callerKey,
    envelope,
    // /clear starts nothing unless an ambiguous rewind needs settlement first.
    prepareSession: sendPreparation(context, envelope, { refusesInRun: true }, selection),
    journal: () => context.sessions.get(sessionId)?.journal,
    currentWork: () =>
      hostStructuredAgentSessionCurrentWork({ store, sessions: context.sessions }, sessionId),
    readWork: (operation) =>
      readHostStructuredAgentSessionWork(
        { store, sessions: context.sessions },
        sessionId,
        operation
      ),
    publish: (journal) => context.publish(sessionId, journal),
    now: context.now,
    plan: {
      method: 'agentSession.conversationCommand',
      fields: { command },
      // This writes the conversation independently of provider ownership.
      conversationWrite: true,
      recoverUnknownFromDurableState: true,
      settlesWithWrite: true,
      successReceipt: () =>
        store.conversationReceipts.clear(
          () => {
            if (!clear) {
              throw new Error('agent_session_clear_not_completed')
            }
            return clear
          },
          { callerKey: caller.callerKey, operationId: clientOperationId }
        ),
      replay: (_ctx, outcome) => {
        if (outcome.status === 'succeeded' && outcome.conversationCommand) {
          return outcome.conversationCommand
        }
        const prior = matching()
        return prior?.phase === 'committed' ? prior : null
      },
      // A pending row can run; an unknown OMP reset may already have changed the transcript.
      rerunWhenReplayMissing: () =>
        command !== 'clear' || store.getRecord(sessionId)?.provider !== 'omp',
      run: async (ctx) => {
        const record = store.requireWritableRecord(sessionId)
        if (command === 'compact' || (command === 'new' && record.provider !== 'omp')) {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_operation_invalid',
              { reason: 'requestMalformed' },
              'Unsupported conversation command.'
            )
          }
        }
        const blocked = await conversationCommandBlocked(
          ctx,
          record,
          { views: context.readChildWork(sessionId), open: context.childWorkOpen(sessionId) },
          context.sessions.get(sessionId)?.child ? undefined : 'at-rest'
        )
        if (blocked) {
          return { ok: false, refusal: blocked }
        }
        await context.stopAgent(sessionId, { cause: 'context-clear' })
        const stopped = store.requireWritableRecord(sessionId)
        const fence = stopped.lease.runtimeFence
        const rechecked = await conversationCommandBlocked(
          { ...ctx, fence },
          stopped,
          { views: context.readChildWork(sessionId), open: context.childWorkOpen(sessionId) },
          'at-rest'
        )
        if (rechecked) {
          return { ok: false, refusal: rechecked }
        }
        const completed: AgentSessionConversationClear['command'] = {
          // Both boundaries use the existing on-disk clear format. The fingerprint distinguishes /new.
          command: 'clear',
          runtimeFence: fence,
          operationId: clientOperationId,
          callerKey: caller.callerKey,
          phase: 'committed',
          state: 'completed'
        }
        const resetOmp =
          command === 'clear' &&
          stopped.provider === 'omp' &&
          stopped.providerHandleChain.length > 0
        clear = {
          sessionId,
          fence,
          command: completed,
          now: context.now(),
          retainProviderHandle: resetOmp
        }
        if (!ctx.operationReceipt) {
          throw new Error('agent_session_clear_receipt_missing')
        }
        if (resetOmp) {
          const adapter = context.deps.agents.registration(stopped.provider)?.adapter
          if (!adapter?.resetSessionContext) {
            throw new Error('OMP context reset is unavailable.')
          }
          const claim = await store.claimOperation({
            callerKey: caller.callerKey,
            operationId: clientOperationId
          })
          if (claim.claim !== 'won') {
            return { ok: false, refusal: agentSessionOperationOutcomeUnknown(clientOperationId) }
          }
          await adapter.resetSessionContext(stopped)
        }
        await ctx.journal.write(
          { kind: 'context-clear', boundary: providerContextBoundaryForClear(clear) },
          () => ({ receipt: ctx.operationReceipt })
        )
        return { ok: true, value: completed }
      }
    }
  })
  if (result.ok && (command === 'clear' || command === 'new')) {
    context.clearPromptSuggestion?.(sessionId)
    try {
      context.publishConversationName?.(sessionId)
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(context.deps.logger).warn(
        'Chat name publication failed',
        { scope: 'conversation-name', sessionId, error }
      )
    }
    reportContextCleared(context, sessionId, contextIdForClear(caller.callerKey, clientOperationId))
  }
  return result.ok &&
    'runtimeFence' in result.value &&
    typeof result.value.runtimeFence === 'number'
    ? { ...result, fence: result.value.runtimeFence }
    : result
}

/** Reads the time the clear committed, so a replay repairs a report the first run lost to a quit. */
function reportContextCleared(
  { deps }: StructuredAgentSessionMutationContext,
  sessionId: string,
  contextId: string
): void {
  const record = deps.store.getRecord(sessionId)
  const boundary = record?.providerContextBoundary
  // A later clear or agent switch owns the boundary now.
  if (!record || boundary?.operationId !== contextId) {
    return
  }
  void deps
    .onContextCleared?.(record, boundary.clearedAt)
    .catch((error: unknown) =>
      neverThrowingStructuredAgentSessionLogger(deps.logger).warn(
        'Reporting a cleared chat failed',
        { scope: 'context-cleared', sessionId, error }
      )
    )
}
