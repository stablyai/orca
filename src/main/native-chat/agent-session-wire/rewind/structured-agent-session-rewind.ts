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
import {
  recoverStructuredRewind,
  type StructuredRewindRecoveryOutcome
} from './structured-rewind-recovery'
import { keptRunningProviderRelayPid } from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import { persistRewindRecord } from './structured-rewind-record'
import {
  rewindInDoubt,
  sendPreparation
} from '../operations/structured-agent-session-send-preparation'
import {
  checkStructuredRewindFilesAvailability,
  finalizeStructuredRewindFiles,
  persistRefusedStructuredRewind
} from './structured-rewind-files'

const KEPT_AGENT_WAIT_MS = 1_500

function immediateRewindFailure(
  recovered: StructuredRewindRecoveryOutcome,
  ctx: { operationReceipt?: { isCommitted: () => boolean } },
  store: StructuredAgentSessionMutationContext['deps']['store'],
  sessionId: string,
  clientOperationId: string
): ReturnType<typeof rewindRefusal> | null {
  if (recovered.status === 'refused') {
    return rewindRefusal(recovered.reason)
  }
  const committedRewind = store.getRecord(sessionId)?.rewind
  if (
    recovered.status !== 'completed' ||
    ctx.operationReceipt?.isCommitted() !== true ||
    committedRewind?.operationId !== clientOperationId ||
    committedRewind.phase !== 'completed'
  ) {
    return rewindRefusal('outcome-unknown')
  }
  return null
}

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
  const restoreFiles = params.restoreFiles === true
  const fields = {
    itemId: params.itemId,
    expectedEpoch: params.expectedEpoch,
    ...(params.restoreFiles !== undefined ? { restoreFiles: params.restoreFiles } : {})
  }
  const operation = { method: 'agentSession.rewind', fields }
  // A fork or a fresh session can be saved without a running agent; other rewinds require the provider itself.
  const agent = store.getConversation(sessionId)?.provider
  const registration = agent === undefined ? null : context.deps.agents.registration(agent)
  const portable = registration?.definition.capabilities.portableRewind === true
  const rewindsByFork = portable || registration?.adapter.forkForRewind !== undefined
  const run = async (selection: ReadyOperationSelection) => {
    const usesConversationWrite = rewindsByFork || selection.skipAgent === true
    let completionReceipt: JournalOperationReceipt | undefined
    const result = await admitAndRunAgentSessionMutation<AgentSessionRewindResult>({
      store,
      adapter: context.deps.adapter,
      agents: context.deps.agents,
      logger: context.deps.logger,
      callerKey: caller.callerKey,
      envelope: params.envelope,
      prepareSession: usesConversationWrite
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
        ...(usesConversationWrite ? { conversationWrite: true } : {}),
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
          const cut = await structuredRewindCut(ctx.journal, {
            itemId: params.itemId,
            provider: record.provider,
            nativeId: head?.nativeId ?? '',
            portable
          })
          if (!cut) {
            return rewindRefusal('invalid-target')
          }
          // A kept agent not yet attached still holds the turns a portable rewind drops; its stop can't reach it.
          if (
            portable &&
            !('journalOnly' in cut) &&
            !context.sessions.get(sessionId)?.child &&
            (await keptAgentAlive(record))
          ) {
            return rewindRefusal('busy')
          }
          if ('beforeTurnId' in cut && !selection.child) {
            return rewindRefusal('busy')
          }
          if (restoreFiles) {
            const fileProblem = await checkStructuredRewindFilesAvailability(
              context,
              sessionId,
              params.itemId
            )
            if (fileProblem) {
              return rewindRefusal(fileProblem)
            }
          }
          const fork =
            'beforeMessage' in cut
              ? await ctx.adapter.forkForRewind?.({
                  record,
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
          const journalOnlyFields =
            'journalOnly' in cut
              ? {
                  journalOnly: true as const,
                  journalOnlyTailSequence: (await ctx.journal.reads.cursor()).sequence
                }
              : {}
          const prepared: AgentSessionRewindRecord = {
            operationId: clientOperationId,
            callerKey: caller.callerKey,
            itemId: params.itemId,
            providerItemId: await providerItemIdOf(ctx.journal, params.itemId),
            expectedEpoch: params.expectedEpoch,
            ...(restoreFiles ? { restoreFiles: true } : {}),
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
            ...('freshSession' in cut ? { portable: true as const } : {}),
            ...journalOnlyFields,
            ...(contextFloor && record.providerContextBoundary
              ? {
                  contextClearOperationId: record.providerContextBoundary.operationId,
                  contextClearSequence: contextFloor.sequence
                }
              : {})
          }
          await persistRewindRecord(store, sessionId, ctx.fence, prepared)
          ctx.publish()
          store.requireWritableRecord(sessionId)
          const provider =
            'journalOnly' in cut
              ? { ok: true as const }
              : 'beforeTurnId' in cut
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
              await persistRefusedStructuredRewind(context, sessionId, prepared, reason)
            }
            return rewindRefusal(reason)
          }
          const files = await finalizeStructuredRewindFiles(
            context,
            sessionId,
            fence,
            prepared,
            restoreFiles
          )
          const journal = context.sessions.get(sessionId)!.journal
          await attachContext.runtimeState.flushEventSink(sessionId)
          const recovered = await recoverStructuredRewind(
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
          const failure = immediateRewindFailure(
            recovered,
            ctx,
            store,
            sessionId,
            clientOperationId
          )
          if (failure) {
            return failure
          }
          context.clearPromptSuggestion?.(sessionId)
          const cursor = await journal.reads.cursor()
          return {
            ok: true,
            value: {
              itemId: params.itemId,
              epoch: cursor.epoch,
              ...(contextFloor ? { sequence: cursor.sequence } : {}),
              ...(restoreFiles ? { ...files, filesRestored: files.filesRestored === true } : {})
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
      // An agent the terminal host kept still holds the dropped turns: attach it so the stop ends it.
      needsAgent: () =>
        !rewindsByFork || (portable && keptRunningProviderRelayPid(sessionId) !== null),
      beforeAgent: async (current) => {
        const journal = context.sessions.get(sessionId)?.journal
        const behindClear = await rewindRefusalBehindClear(journal, params)
        if (behindClear) {
          return behindClear
        }
        if (current && !rewindInDoubt(current) && journal) {
          const head = agentSessionProviderHandleChainHead(current.providerHandleChain)?.handle
          const cut = await structuredRewindCut(journal, {
            itemId: params.itemId,
            provider: current.provider,
            nativeId: head?.nativeId ?? '',
            portable
          })
          if (cut && 'journalOnly' in cut) {
            return { ok: true, skipAgent: true }
          }
        }
        return null
      }
    }
  )
}

/** Stop the old child so the next start resumes the fork or starts the fresh session. */
async function stopForFork(context: StructuredAgentSessionMutationContext, sessionId: string) {
  await context.stopAgent(sessionId, { cause: 'evict', evictedBy: 'rewind', resting: true })
  return { ok: true as const }
}

const keptAgentAlive = async (record: Parameters<typeof providerRelayRunLiveness>[0]) =>
  (await providerRelayRunLiveness(record, { waitMs: KEPT_AGENT_WAIT_MS, observe: true })) !== 'gone'
