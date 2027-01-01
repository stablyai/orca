import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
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
export function runStructuredConversationCommand(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: ConversationCommandParams
): Promise<AgentSessionMutationResult<AgentSessionConversationCommandResult>> {
  return runAfterRewindStart(
    context,
    caller.callerKey,
    params.envelope,
    { method: 'agentSession.conversationCommand', fields: { command: params.command } },
    (selection) => clearUnderSerialize(context, caller, params, selection)
  )
}

// A committed clear can lose its report while settlement reads the live head. Keep only
// unreported commits, scoped to this store. A retry's current cursor can cover newer cards.
const unreportedClears = new WeakMap<
  object,
  Map<string, { contextId: string; cursor: AgentJournalCursor }>
>()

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
  const contextId = contextIdForClear(caller.callerKey, clientOperationId)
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
      // No committed clear means no effects, so replay can safely rerun it.
      rerunWhenReplayMissing: () => true,
      run: async (ctx) => {
        const record = store.requireWritableRecord(sessionId)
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
          command: 'clear',
          runtimeFence: fence,
          operationId: clientOperationId,
          callerKey: caller.callerKey,
          phase: 'committed',
          state: 'completed'
        }
        clear = { sessionId, fence, command: completed, now: context.now() }
        if (!ctx.operationReceipt) {
          throw new Error('agent_session_clear_receipt_missing')
        }
        const commit = await ctx.journal.write(
          { kind: 'context-clear', boundary: providerContextBoundaryForClear(clear) },
          () => ({ receipt: ctx.operationReceipt })
        )
        const pending = unreportedClears.get(store) ?? new Map()
        pending.set(sessionId, { contextId, cursor: commit.cursor })
        unreportedClears.set(store, pending)
        return { ok: true, value: completed }
      }
    }
  })
  if (result.ok && command === 'clear') {
    context.clearPromptSuggestion?.(sessionId)
    try {
      context.publishConversationName?.(sessionId)
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(context.deps.logger).warn(
        'Chat name publication failed',
        { scope: 'conversation-name', sessionId, error }
      )
    }
    void reportContextCleared(context, sessionId, contextId)
  }
  return result.ok &&
    'runtimeFence' in result.value &&
    typeof result.value.runtimeFence === 'number'
    ? { ...result, fence: result.value.runtimeFence }
    : result
}

/** Reads the time the clear committed, so a replay repairs a report the first run lost to a quit. */
async function reportContextCleared(
  { deps }: StructuredAgentSessionMutationContext,
  sessionId: string,
  contextId: string
): Promise<void> {
  try {
    const record = deps.store.getRecord(sessionId)
    const boundary = record?.providerContextBoundary
    // A later clear or agent switch owns the boundary now.
    if (!record || boundary?.operationId !== contextId) {
      return
    }
    const pending = unreportedClears.get(deps.store)
    const commit = pending?.get(sessionId)
    const cursor = commit?.contextId === contextId ? commit.cursor : undefined
    await deps.onContextCleared?.(record, boundary.clearedAt, cursor)
    // A failed report needs its original cursor on retry. A newer clear may now own this slot.
    if (cursor && pending && pending.get(sessionId) === commit) {
      pending.delete(sessionId)
    }
  } catch (error) {
    neverThrowingStructuredAgentSessionLogger(deps.logger).warn('Reporting a cleared chat failed', {
      scope: 'context-cleared',
      sessionId,
      error
    })
  }
}
