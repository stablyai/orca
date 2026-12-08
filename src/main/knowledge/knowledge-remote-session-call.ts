import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readKnowledgeSessionFlush } from './knowledge-session-flush-source'
import { knowledgeFederatedDescendantContext } from './knowledge-federated-descendant-context'
import { knowledgeFederatedWorkerContext } from './knowledge-federated-worker-context'
import { knowledgeRemoteWorkerContext } from './knowledge-remote-worker-context'
import type { RpcContext } from '../runtime/rpc/core'
import { isAgentRpcCaller } from '../runtime/rpc/callers/rpc-caller-identity'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { readActingSessionRecord } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { knowledgeRemoteCalls } from './knowledge-remote-runtime'
import type { KnowledgeRemoteOperation } from '../../shared/knowledge/knowledge-remote-protocol'

export async function knowledgeRemoteSessionCall(
  context: RpcContext,
  operation: KnowledgeRemoteOperation
): Promise<{ value: unknown } | null> {
  if (
    !isAgentRpcCaller(context.caller) ||
    context.plugin ||
    context.pairedDeviceId !== undefined ||
    context.callerScope?.kind === 'bot-share'
  ) {
    return null
  }
  const runtime = context.runtime
  const caller = sessionCallerOf(context.orchestrationCaller)
  const terminal = caller
    ? null
    : runtime.verifyOrchestrationCompatibilityCaller(context.orchestrationCompatibilityEvidence, {
        currentRuntimeLaunchSufficient: true
      })
  const address = caller?.address ?? terminal?.terminalHandle
  if (!address) {
    return null
  }
  const paneKey = caller?.paneKey ?? terminal?.paneKey ?? undefined
  const records = readAgentSessionRecordStore()
  const actorFence = caller ? records?.getRecord(caller.sessionId)?.currentFence : undefined
  const additionalCheck = () => {
    if (
      caller &&
      (!records?.getRecord(caller.sessionId) ||
        records.getRecord(caller.sessionId)?.currentFence !== actorFence)
    ) {
      throw new Error('Remote Knowledge session was removed or replaced')
    }
    if (terminal) {
      const proof = runtime.verifyOrchestrationCompatibilityCaller(
        context.orchestrationCompatibilityEvidence
      )
      if (
        !proof ||
        proof.launchTokenHash !== terminal.launchTokenHash ||
        proof.processIncarnation !== terminal.processIncarnation ||
        proof.paneKey !== terminal.paneKey
      ) {
        throw new Error('Remote Knowledge terminal authority is stale')
      }
    }
  }
  const captured =
    knowledgeFederatedDescendantContext(
      runtime,
      address,
      paneKey,
      additionalCheck,
      context.signal
    ) ??
    knowledgeRemoteWorkerContext(runtime, address, paneKey, additionalCheck, context.signal) ??
    knowledgeFederatedWorkerContext(
      runtime,
      paneKey,
      terminal?.processIncarnation,
      additionalCheck,
      context.signal
    )

  if (!captured) {
    return null
  }
  const flush = caller ? await readKnowledgeSessionFlush(runtime, caller.sessionId) : null
  const revalidate = async () => {
    if (
      caller &&
      flush &&
      (await readKnowledgeSessionFlush(runtime, caller.sessionId))?.flushId !== flush.flushId
    ) {
      throw new Error('Remote Knowledge flush context changed')
    }
    captured.assertCurrent()
    if (
      terminal &&
      captured.kind === 'dispatch' &&
      !runtime.getOrchestrationDb().isDispatchProcessCurrent({
        dispatchId: captured.dispatch.id,
        paneKey: terminal.paneKey,
        processIncarnation: terminal.processIncarnation
      })
    ) {
      throw new Error('Remote Knowledge terminal process changed')
    }
    if (caller) {
      await readActingSessionRecord(runtime, caller.sessionId, 'bots.knowledge.sessionQuery')
    }
    captured.assertCurrent()
  }
  await revalidate()
  const value = await knowledgeRemoteCalls(runtime).submit(operation, {
    ...captured,
    revalidate,
    ...(captured.memoryFlush
      ? { memoryFlush: captured.memoryFlush }
      : flush
        ? { memoryFlush: { flushId: flush.flushId } }
        : {})
  })
  await revalidate()
  return { value }
}
