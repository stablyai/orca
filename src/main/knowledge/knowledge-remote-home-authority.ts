import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import {
  knowledgeMemoryFlushSchema,
  type KnowledgeMemoryFlush
} from '../../shared/knowledge/knowledge-memory-flush'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import type { KnowledgeFederatedOrigin } from '../../shared/knowledge/knowledge-federated-origin'
import { captureFederatedKnowledgeAuthority } from './knowledge-federated-home-context'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { captureRemoteKnowledgeAuthority } from '../runtime/orchestration/db/remote-owned/remote-knowledge-authority'
import {
  remoteServerPin,
  remoteRunLinkPinMatches,
  type RemoteServerPin
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { approvedKnowledgePlugin } from './knowledge-plugin-authority'
import type { KnowledgeInvocationAuthority } from './knowledge-worker-client'

export async function knowledgeRemoteHomeAuthority(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getOrchestrationDb'
    | 'resolveOrchestrationWorkerServer'
    | 'ensureStructuredAgentSessionHost'
    | 'callOrchestrationWorkerServer'
    | 'bots'
  >,
  target: {
    callId?: string
    memoryFlush?: KnowledgeMemoryFlush
    conversationId: string
    dispatchId: string
    peerRunId: string
    rootDispatchId?: string
    route?: 'remote-owned' | 'federated'
    runtimeEpoch?: string
    origin?: KnowledgeFederatedOrigin
  },
  server: RemoteServerPin,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<KnowledgeInvocationAuthority> {
  const plugin = approvedKnowledgePlugin()
  const db = runtime.getOrchestrationDb()
  const capture =
    target.route === 'federated'
      ? captureFederatedKnowledgeAuthority(db, target, server)
      : captureRemoteKnowledgeAuthority(db, target, server)
  await runtime.ensureStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  const initial = capture.delegation
  const assertCurrent = () => {
    signal?.throwIfAborted()
    if (!isCurrent() || runtime.getOrchestrationDb() !== db) {
      throw new Error('Knowledge remote invocation is no longer current')
    }
    plugin.assertCurrent()
    runtime.bots.assertEnabled()
    capture.assertCurrent()
    const root = store?.getRecord(initial.rootSessionId)
    if (
      !store ||
      !root ||
      !isBotOwnChat(root, db, store) ||
      botOfSession(runtime.bots, initial.rootSessionId)?.id !== initial.audience.botId
    ) {
      throw new Error('Remote Knowledge root conversation is no longer authorized')
    }
  }
  const revalidate = async () => {
    assertCurrent()
    const current = await runtime.resolveOrchestrationWorkerServer(server.environment_id)
    if (!remoteRunLinkPinMatches(server, remoteServerPin(current))) {
      throw new Error('Remote Knowledge pairing changed during invocation')
    }
    if (target.callId) {
      await runtime.callOrchestrationWorkerServer(
        server.environment_id,
        'orchestration.knowledgeCallStatus',
        { callId: target.callId },
        15_000,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairing_revision ?? undefined }
      )
    }
    assertCurrent()
  }
  return pinKnowledgeStorageAuthority(knowledgeRuntime(), {
    audience:
      initial.audience.kind === 'owner-private'
        ? { ...initial.audience, sessionId: target.dispatchId }
        : initial.audience,
    writesEnabled: initial.writesEnabled,
    memoryFlush: target.memoryFlush
      ? knowledgeMemoryFlushSchema.parse(target.memoryFlush)
      : initial.memoryFlush,
    signal,
    assertCurrent,
    revalidate,
    watchRevocation: knowledgeAuthorityWatch(
      runtime,
      { assertCurrent, revalidate, watchRevocation: plugin.watchRevocation },
      {
        sessions: [initial.rootSessionId],
        dispatches: [target.dispatchId, target.rootDispatchId ?? target.dispatchId],
        botId: initial.audience.botId,
        remote: true,
        environmentId: server.environment_id
      }
    )
  })
}
