import { parseKnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { knowledgeMemoryContextSchema } from '../../shared/knowledge/knowledge-memory-context'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { approvedKnowledgePlugin } from './knowledge-plugin-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import { knowledgeFederatedDescendantContext } from './knowledge-federated-descendant-context'
import { knowledgeRemoteCalls } from './knowledge-remote-runtime'
import { knowledgeRemoteWorkerContext } from './knowledge-remote-worker-context'

export async function readKnowledgeWorkerPermissions(
  runtime: OrcaRuntimeService,
  dispatchId: string
): Promise<{ writesEnabled: boolean } | null> {
  try {
    const db = runtime.getOrchestrationDb()
    const dispatch = db.getDispatchContextById(dispatchId)
    if (!dispatch) {
      return null
    }
    const signal = AbortSignal.timeout(1000)
    const check = () => {
      signal.throwIfAborted()
      const current = db.getDispatchContextById(dispatchId)
      if (
        runtime.getOrchestrationDb() !== db ||
        !current ||
        current.consumer_generation !== dispatch.consumer_generation ||
        current.knowledge_memory_flush !== dispatch.knowledge_memory_flush ||
        current.capability_revoked_at !== null ||
        db.isWorkerStopRequested(dispatchId)
      ) {
        throw new Error('Knowledge prompt worker authority changed')
      }
    }
    const input = { at: 0, includeIndex: false, message: '', recallLimit: 1 }
    const remote = dispatch.assignee_handle
      ? (knowledgeFederatedDescendantContext(
          runtime,
          dispatch.assignee_handle,
          dispatch.assignee_pane_key ?? undefined,
          check,
          signal
        ) ??
        knowledgeRemoteWorkerContext(
          runtime,
          dispatch.assignee_handle,
          dispatch.assignee_pane_key ?? undefined,
          check,
          signal
        ))
      : null
    if (remote) {
      if (remote.dispatch.id !== dispatchId) {
        return null
      }
      const result = knowledgeMemoryContextSchema.parse(
        await knowledgeRemoteCalls(runtime).submit({ operation: 'memoryContext', input }, remote)
      )
      remote.assertCurrent()
      return result.available ? { writesEnabled: result.writesEnabled } : null
    }
    const delegated = parseKnowledgeDelegation(dispatch.knowledge_audience)
    if (!delegated) {
      return null
    }
    const plugin = approvedKnowledgePlugin()
    const store = readAgentSessionRecordStore()
    const assertCurrent = () => {
      check()
      plugin.assertCurrent()
      runtime.bots.assertEnabled()
      const root = store?.getRecord(delegated.rootSessionId)
      if (
        !root ||
        !store ||
        !isBotOwnChat(root, db, store) ||
        botOfSession(runtime.bots, delegated.rootSessionId)?.id !== delegated.audience.botId ||
        db.getDispatchContextById(dispatchId)?.knowledge_audience !== dispatch.knowledge_audience
      ) {
        throw new Error('Knowledge prompt root authority changed')
      }
    }
    const target = knowledgeRuntime()
    const result = knowledgeMemoryContextSchema.parse(
      await target.worker.call(
        { operation: 'memoryContext', registryDirectory: target.registryDirectory, input },
        {
          audience:
            delegated.audience.kind === 'owner-private'
              ? { ...delegated.audience, sessionId: dispatchId }
              : delegated.audience,
          writesEnabled: delegated.writesEnabled,
          memoryFlush:
            parseKnowledgeMemoryFlush(dispatch.knowledge_memory_flush) ?? delegated.memoryFlush,
          signal,
          assertCurrent,
          watchRevocation: plugin.watchRevocation
        }
      )
    )
    assertCurrent()
    return result.available ? { writesEnabled: result.writesEnabled } : null
  } catch {
    return null
  }
}
