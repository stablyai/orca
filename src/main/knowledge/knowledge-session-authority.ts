import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { parseKnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import { knowledgeSessionFlushSource } from './knowledge-session-flush-source'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import type { KnowledgeInvocationAuthority } from './knowledge-worker-client'
import type { RpcContext } from '../runtime/rpc/core'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { isAgentRpcCaller } from '../runtime/rpc/callers/rpc-caller-identity'
import { approvedKnowledgePlugin } from './knowledge-plugin-authority'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { readActingSessionRecord } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { readKnowledgeBotSessionDelegation } from './knowledge-bot-session-delegation'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'

export async function knowledgeSessionAuthority(
  context: RpcContext
): Promise<KnowledgeInvocationAuthority> {
  const runtime = context.runtime
  runtime.bots.assertEnabled()
  if (
    !isAgentRpcCaller(context.caller) ||
    context.plugin ||
    context.callerScope?.kind === 'bot-share' ||
    context.pairedDeviceId !== undefined
  ) {
    throw new InvalidArgumentError(
      'Knowledge tools require a host-verified bot session or delegated worker'
    )
  }
  const plugin = approvedKnowledgePlugin()
  const db = runtime.getOrchestrationDb()
  const caller = sessionCallerOf(context.orchestrationCaller)
  const terminal = caller
    ? null
    : runtime.verifyOrchestrationCompatibilityCaller(context.orchestrationCompatibilityEvidence, {
        currentRuntimeLaunchSufficient: true
      })
  if (!caller && !terminal) {
    throw new InvalidArgumentError('Knowledge caller authority is missing')
  }
  const dispatch = db.getActiveDispatchForIdentity(
    caller?.address ?? terminal!.terminalHandle,
    caller?.paneKey ?? terminal?.paneKey ?? undefined
  )
  const delegated = dispatch ? parseKnowledgeDelegation(dispatch.knowledge_audience) : null
  if (dispatch && !delegated) {
    throw new InvalidArgumentError(
      'This worker has no trusted Knowledge delegation; start a fresh worker from its bot conversation'
    )
  }
  await runtime.ensureStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!store) {
    throw new InvalidArgumentError('Knowledge cannot verify its root conversation on this host')
  }
  const flush = caller ? await knowledgeSessionFlushSource(runtime, caller.sessionId) : null
  const initial =
    flush ??
    delegated ??
    (caller ? await readKnowledgeBotSessionDelegation(runtime, caller.sessionId) : null)
  if (!initial) {
    throw new InvalidArgumentError('Knowledge caller has no authorized bot conversation')
  }
  const botId = initial.audience.botId
  const actorId = caller?.sessionId ?? dispatch!.id
  const actorFence = caller ? store.getRecord(caller.sessionId)?.currentFence : undefined
  const assertCurrent = () => {
    context.signal?.throwIfAborted()
    runtime.bots.assertEnabled()
    plugin.assertCurrent()
    const root = store.getRecord(initial.rootSessionId)
    if (
      !root ||
      !isBotOwnChat(root, db, store) ||
      botOfSession(runtime.bots, initial.rootSessionId)?.id !== botId
    ) {
      throw new InvalidArgumentError(
        'Knowledge root conversation is no longer authorized for this bot'
      )
    }
    if (
      caller &&
      (!store.getRecord(caller.sessionId) ||
        store.getRecord(caller.sessionId)?.currentFence !== actorFence)
    ) {
      throw new InvalidArgumentError('Knowledge calling session was removed or replaced')
    }
    if (terminal) {
      const proof = runtime.verifyOrchestrationCompatibilityCaller(
        context.orchestrationCompatibilityEvidence
      )
      if (
        !proof ||
        proof.terminalHandle !== terminal.terminalHandle ||
        proof.paneKey !== terminal.paneKey ||
        proof.processIncarnation !== terminal.processIncarnation ||
        proof.launchTokenHash !== terminal.launchTokenHash ||
        !dispatch ||
        !db.isDispatchProcessCurrent({
          dispatchId: dispatch.id,
          paneKey: proof.paneKey,
          processIncarnation: proof.processIncarnation
        })
      ) {
        throw new InvalidArgumentError('Knowledge terminal worker authority is stale or revoked')
      }
    }
    if (dispatch) {
      const current = db.getActiveDispatchForIdentity(
        caller?.address ?? terminal!.terminalHandle,
        caller?.paneKey ?? terminal?.paneKey ?? undefined
      )
      if (
        current?.id !== dispatch.id ||
        current.knowledge_audience !== dispatch.knowledge_audience ||
        current.knowledge_memory_flush !== dispatch.knowledge_memory_flush ||
        current.consumer_generation !== dispatch.consumer_generation ||
        current.capability_revoked_at !== null ||
        db.isWorkerStopRequested(dispatch.id)
      ) {
        throw new InvalidArgumentError('Knowledge worker delegation changed or was revoked')
      }
    }
  }
  const revalidate = async () => {
    assertCurrent()
    if (caller) {
      await readActingSessionRecord(runtime, caller.sessionId, 'bots.knowledge.sessionQuery')
    }
    if (
      !dispatch &&
      caller &&
      JSON.stringify(await readKnowledgeBotSessionDelegation(runtime, caller.sessionId)) !==
        JSON.stringify(initial)
    ) {
      throw new InvalidArgumentError(
        'Knowledge turn authority changed; retry from the current turn'
      )
    }
    assertCurrent()
  }
  return pinKnowledgeStorageAuthority(knowledgeRuntime(), {
    audience:
      initial.audience.kind === 'owner-private'
        ? { ...initial.audience, sessionId: actorId }
        : initial.audience,
    writesEnabled: initial.writesEnabled,
    memoryFlush: parseKnowledgeMemoryFlush(dispatch?.knowledge_memory_flush) ?? initial.memoryFlush,
    signal: context.signal,
    assertCurrent,
    revalidate,
    watchRevocation: knowledgeAuthorityWatch(
      runtime,
      { assertCurrent, revalidate, watchRevocation: plugin.watchRevocation },
      {
        sessions: [initial.rootSessionId, actorId],
        turns: !dispatch && caller ? [caller.sessionId] : [],
        dispatches: dispatch ? [dispatch.id] : [],
        botId
      }
    )
  })
}
