import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { knowledgeBindingSchema } from '../../shared/knowledge/knowledge-binding'
import { parseKnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import { knowledgeSessionFlushSource } from './knowledge-session-flush-source'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { optionalApprovedKnowledgePlugin } from './knowledge-plugin-authority'
import { readKnowledgeBotSessionDelegation } from './knowledge-bot-session-delegation'
import type { KnowledgeInvocationAuthority } from './knowledge-worker-client'

export async function knowledgeHostSessionAuthority(
  runtime: OrcaRuntimeService,
  sessionId: string,
  opening?: AgentJournalMessageItem,
  signal?: AbortSignal
): Promise<KnowledgeInvocationAuthority> {
  const authority = await optionalKnowledgeHostSessionAuthority(runtime, sessionId, opening, signal)
  if (!authority) {
    throw new Error('Knowledge session has no configured bot audience')
  }
  return authority
}

export async function optionalKnowledgeHostSessionAuthority(
  runtime: OrcaRuntimeService,
  sessionId: string,
  opening?: AgentJournalMessageItem,
  signal?: AbortSignal
): Promise<KnowledgeInvocationAuthority | null> {
  const plugin = optionalApprovedKnowledgePlugin()
  if (!plugin) {
    return null
  }
  const store = readAgentSessionRecordStore()
  const db = runtime.getOrchestrationDb()
  const record = store?.getRecord(sessionId)
  if (!store || !isOrcaSessionId(sessionId) || !record) {
    throw new Error('Knowledge has no host-owned session context')
  }
  const party = resolveOrcaSessionParty(sessionId, db, store)
  const dispatch = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
  const delegated = dispatch ? parseKnowledgeDelegation(dispatch.knowledge_audience) : null
  if ((dispatch || party.terminalHandle) && !delegated) {
    throw new Error('Knowledge worker has no trusted delegation')
  }
  const flush = await knowledgeSessionFlushSource(runtime, sessionId, opening)
  const initial =
    flush ?? delegated ?? (await readKnowledgeBotSessionDelegation(runtime, sessionId, opening))
  if (!initial) {
    return null
  }
  const assertCurrent = () => {
    signal?.throwIfAborted()
    plugin.assertCurrent()
    runtime.bots.assertEnabled()
    const root = store.getRecord(initial.rootSessionId)
    if (
      store.getRecord(sessionId)?.currentFence !== record.currentFence ||
      !root ||
      !isBotOwnChat(root, db, store) ||
      botOfSession(runtime.bots, initial.rootSessionId)?.id !== initial.audience.botId
    ) {
      throw new Error('Knowledge session context is no longer authorized')
    }
    if (dispatch) {
      const current = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
      if (
        current?.id !== dispatch.id ||
        current.knowledge_audience !== dispatch.knowledge_audience ||
        current.knowledge_memory_flush !== dispatch.knowledge_memory_flush ||
        current.consumer_generation !== dispatch.consumer_generation ||
        current.capability_revoked_at !== null ||
        db.isWorkerStopRequested(dispatch.id)
      ) {
        throw new Error('Knowledge worker context changed or was revoked')
      }
    }
  }
  const revalidate = async () => {
    assertCurrent()
    if (
      !dispatch &&
      JSON.stringify(await readKnowledgeBotSessionDelegation(runtime, sessionId, opening)) !==
        JSON.stringify(initial)
    ) {
      throw new Error('Knowledge session audience changed during context preparation')
    }
    assertCurrent()
  }
  const target = knowledgeRuntime()
  const authority: KnowledgeInvocationAuthority = {
    audience:
      initial.audience.kind === 'owner-private'
        ? { ...initial.audience, sessionId }
        : initial.audience,
    writesEnabled: initial.writesEnabled,
    memoryFlush: parseKnowledgeMemoryFlush(dispatch?.knowledge_memory_flush) ?? initial.memoryFlush,
    signal,
    assertCurrent,
    revalidate,
    watchRevocation: knowledgeAuthorityWatch(
      runtime,
      { assertCurrent, revalidate, watchRevocation: plugin.watchRevocation },
      {
        sessions: [initial.rootSessionId, sessionId],
        turns: dispatch ? [] : [sessionId],
        dispatches: dispatch ? [dispatch.id] : [],
        botId: initial.audience.botId
      }
    )
  }
  const binding = knowledgeBindingSchema
    .nullable()
    .parse(
      await target.worker.call(
        { operation: 'binding', registryDirectory: target.registryDirectory },
        authority
      )
    )
  if (!binding) {
    return null
  }
  return pinKnowledgeStorageAuthority(target, authority)
}
