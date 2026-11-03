import { usableJournalHistoryOrigin } from '../../agent-session-journal/context-epochs/journal-history-origin'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import type {
  AgentSessionRewindParams,
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionMutationResult } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { runWithReadyStructuredAgentSessionOperation } from '../operations/structured-agent-session-ready-operation'
import {
  openWithReadyStructuredAgentSessionChild,
  type ReadyOperationSelection
} from '../operations/structured-agent-session-operation-child'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { admitAndRunAgentSessionMutation } from '../operations/structured-agent-session-mutation-admission'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { conversationCommandBlocked } from '../operations/structured-conversation-command-admission'
import { completedStructuredRewind } from './structured-rewind-replay'
import { rewindRefusal, rewindRefusalBehindClear } from './structured-rewind-refusal'
import {
  isStructuredRewindTarget,
  providerItemIdOf,
  structuredRewindCut
} from './structured-rewind-cut'
import { recoverStructuredRewind } from './structured-rewind-recovery'
import { persistRewindRecord } from './structured-rewind-record'

import {
  rewindInDoubt,
  sendPreparation
} from '../operations/structured-agent-session-send-preparation'

export async function rewindStructuredAgentSession(
  context: StructuredAgentSessionMutationContext,
  attachContext: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams
): Promise<AgentSessionMutationResult<AgentSessionRewindResult>> {
  const { sessionId, clientOperationId } = params.envelope
  const {
    readChildWork,
    childWorkOpen,
    deps: { store }
  } = context
  const fields = { itemId: params.itemId, expectedEpoch: params.expectedEpoch }
  const operation = { method: 'agentSession.rewind', fields }
  // A fork saves at rest unless its provider forks through the agent; other rewinds need the agent.
  const agent = store.getConversation(sessionId)?.provider
  const provider =
    agent === undefined ? undefined : context.deps.agents.registration(agent)?.adapter
  const forksAtRest = provider?.forkForRewind !== undefined && !provider.forksThroughAgent
  const run = async (selection: ReadyOperationSelection) => {
    let completionReceipt: JournalOperationReceipt | undefined
    const result = await admitAndRunAgentSessionMutation<AgentSessionRewindResult>({
      store,
      adapter: context.deps.adapter,
      agents: context.deps.agents,
      logger: context.deps.logger,
      callerKey: caller.callerKey,
      envelope: params.envelope,
      prepareSession: forksAtRest
        ? sendPreparation(context, params.envelope, { refusesInRun: true }, selection)
        : openWithReadyStructuredAgentSessionChild(context, params.envelope, selection),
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
        ...operation,
        ...(forksAtRest ? { conversationWrite: true } : {}),
        recoverUnknownFromDurableState: true,
        settledOutcome: (rewind: AgentSessionRewindResult) => ({
          status: 'succeeded' as const,
          sessionId,
          rewind
        }),
        settlesWithWrite: true,
        successReceipt: () => ({
          stage: (stage) => {
            if (!completionReceipt?.stage) {
              throw new Error('rewind completion requires writer staging')
            }
            return completionReceipt.stage(stage)
          }
        }),
        replay: (_ctx, outcome) => {
          if (outcome.status === 'succeeded' && outcome.rewind) {
            return outcome.rewind
          }
          return completedStructuredRewind(
            store.getConversation(sessionId)?.rewind,
            caller.callerKey,
            clientOperationId
          )
        },
        run: async (ctx) => {
          await attachContext.runtimeState.flushEventSink(sessionId)
          const record = store.requireWritableRecord(sessionId)
          const support = ctx.adapter.rewindSupport?.(sessionId, ctx.agent)
          if (!support?.supported) {
            return rewindRefusal(support?.reason ?? 'unsupported')
          }
          if (rewindInDoubt(record)) {
            return rewindRefusal('outcome-unknown')
          }
          const childWork = { views: readChildWork(sessionId), open: childWorkOpen(sessionId) }
          if (await conversationCommandBlocked(ctx, record, childWork, 'handover')) {
            return rewindRefusal('busy')
          }
          if (ctx.journal.cursor().epoch !== params.expectedEpoch) {
            return rewindRefusal('stale-epoch')
          }
          if (!(await isStructuredRewindTarget(ctx.journal, params.itemId))) {
            return rewindRefusal('invalid-target')
          }
          const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
          const cut = head
            ? await structuredRewindCut(ctx.journal, {
                itemId: params.itemId,
                provider: record.provider,
                nativeId: head.nativeId
              })
            : null
          if (!cut) {
            return rewindRefusal('invalid-target')
          }
          const fork =
            'beforeMessage' in cut
              ? await ctx.adapter.forkForRewind?.({
                  record,
                  fence: ctx.fence,
                  beforeMessage: cut.beforeMessage,
                  rewindOperationId: clientOperationId
                })
              : undefined
          if (fork && !fork.ok) {
            return rewindRefusal(fork.reason)
          }
          const proof =
            'beforeTurnId' in cut
              ? await ctx.adapter.prepareRewind?.({
                  sessionId,
                  fence: ctx.fence,
                  beforeTurnId: cut.beforeTurnId
                })
              : undefined
          if ('beforeTurnId' in cut && !proof?.ok) {
            return rewindRefusal(proof?.reason ?? 'unsupported')
          }
          const contextFloor = (await ctx.journal.reads.rewindTarget(params.itemId)).floor
          const prepared: AgentSessionRewindRecord = {
            operationId: clientOperationId,
            callerKey: caller.callerKey,
            itemId: params.itemId,
            providerItemId: await providerItemIdOf(ctx.journal, params.itemId),
            expectedEpoch: params.expectedEpoch,
            phase: 'prepared',
            ...(fork?.ok
              ? {
                  providerFork: {
                    ...fork.fork,
                    ...(usableJournalHistoryOrigin(await ctx.journal.reads.historyOrigin())
                      ?.kind === 'native_copy'
                      ? {}
                      : { coverage: undefined })
                  }
                }
              : {}),
            ...(proof?.ok ? { providerRevert: proof.revert } : {}),
            ...(contextFloor && record.providerContextBoundary
              ? {
                  contextClearOperationId: record.providerContextBoundary.operationId,
                  contextClearSequence: contextFloor.sequence
                }
              : {})
          }
          try {
            await persistRewindRecord(store, sessionId, ctx.fence, prepared)
          } catch (error) {
            // The chat stays on its source, so stop a child that may already sit on the unrecorded fork.
            if (fork?.ok) {
              await stopForFork(context, sessionId).catch((cause: unknown) =>
                context.deps.logger.warn('agent was not stopped after an unrecorded rewind fork', {
                  scope: 'rewind-fork',
                  sessionId,
                  error: cause
                })
              )
            }
            throw error
          }
          ctx.publish()
          store.requireWritableRecord(sessionId)
          const provider =
            'beforeTurnId' in cut
              ? await ctx.adapter.rewind!({
                  sessionId,
                  fence: ctx.fence,
                  beforeTurnId: cut.beforeTurnId
                })
              : await stopForFork(context, sessionId)
          const fence = store.requireWritableRecord(sessionId).lease.runtimeFence
          if (!provider.ok) {
            const reason = provider.reason
            if (reason !== 'outcome-unknown') {
              await persistRewindRecord(store, sessionId, fence, {
                ...prepared,
                phase: 'refused',
                reason
              })
              const currentJournal = context.sessions.get(sessionId)?.journal
              if (currentJournal) {
                context.publish(sessionId, currentJournal)
              }
            }
            return rewindRefusal(reason)
          }
          await persistRewindRecord(store, sessionId, fence, {
            ...prepared,
            phase: 'provider-succeeded'
          })
          const journal = context.sessions.get(sessionId)!.journal
          await attachContext.runtimeState.flushEventSink(sessionId)
          await recoverStructuredRewind(
            context.deps,
            sessionId,
            journal,
            fence,
            undefined,
            (rewind, currentFence) => {
              completionReceipt = store.conversationReceipts.rewind(sessionId, currentFence, rewind)
              return ctx.operationReceipt!
            }
          )
          context.publish(sessionId, journal)
          context.clearPromptSuggestion?.(sessionId)
          const cursor = await journal.reads.cursor()
          return {
            ok: true,
            value: {
              itemId: params.itemId,
              epoch: cursor.epoch,
              ...(contextFloor ? { sequence: cursor.sequence } : {})
            }
          }
        }
      }
    })
    return result.ok
      ? {
          ...result,
          fence: store.getConversation(sessionId)?.currentFence ?? result.fence,
          cursor: await context.sessions.get(sessionId)!.journal.reads.cursor()
        }
      : result
  }
  return runWithReadyStructuredAgentSessionOperation(
    context,
    caller.callerKey,
    params.envelope,
    operation,
    run,
    {
      needsAgent: () => !forksAtRest,
      beforeAgent: () => rewindRefusalBehindClear(context.sessions.get(sessionId)?.journal, params)
    }
  )
}

/** Stop the old child so the next start resumes the fork. */
async function stopForFork(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
): Promise<{ ok: true }> {
  await context.stopAgent(sessionId, { cause: 'evict', resting: true })
  return { ok: true }
}
