import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import {
  remoteRunLinkPinMatches,
  remoteServerPin
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { approvedKnowledgePlugin } from './knowledge-plugin-authority'
import { readRemoteKnowledgeContext } from './knowledge-remote-context-read'
import { federatedKnowledgeLaunchIndexKey } from './knowledge-remote-launch-index'

export async function prepareFederatedKnowledgeLaunchContext(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  server: OrchestrationWorkerServer
): Promise<{
  text: string
  writesEnabled: boolean
  assertCurrent: () => void
  revalidate: () => Promise<void>
} | null> {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(dispatchId)
  const initial = parseKnowledgeDelegation(dispatch?.knowledge_audience)
  if (!dispatch || !initial) {
    return null
  }
  try {
    const plugin = approvedKnowledgePlugin()
    const store = readAgentSessionRecordStore()
    const signal = AbortSignal.timeout(1000)
    let preparing = true
    const assertCurrent = () => {
      if (preparing) {
        signal.throwIfAborted()
      }
      plugin.assertCurrent()
      runtime.bots.assertEnabled()
      const current = db.getDispatchContextById(dispatchId)
      const federation = db.getFederatedDispatch(dispatchId)
      const root = store?.getRecord(initial.rootSessionId)
      if (
        runtime.getOrchestrationDb() !== db ||
        !root ||
        !store ||
        !isBotOwnChat(root, db, store) ||
        botOfSession(runtime.bots, initial.rootSessionId)?.id !== initial.audience.botId ||
        !current ||
        current.knowledge_audience !== dispatch.knowledge_audience ||
        current.consumer_generation !== dispatch.consumer_generation ||
        current.capability_revoked_at !== null ||
        db.isWorkerStopRequested(dispatchId) ||
        federation?.environment_id !== server.environmentId ||
        federation.peer_fingerprint !== server.peerFingerprint
      ) {
        throw new Error('Federated Knowledge launch context changed or was revoked')
      }
    }
    const revalidate = async () => {
      assertCurrent()
      const currentServer = await runtime.resolveOrchestrationWorkerServer(server.environmentId)
      if (!remoteRunLinkPinMatches(remoteServerPin(currentServer), remoteServerPin(server))) {
        throw new Error('Federated Knowledge pairing changed')
      }
      assertCurrent()
    }
    const authority = await pinKnowledgeStorageAuthority(knowledgeRuntime(), {
      audience:
        initial.audience.kind === 'owner-private'
          ? { ...initial.audience, sessionId: dispatchId }
          : initial.audience,
      writesEnabled: initial.writesEnabled,
      signal,
      assertCurrent,
      revalidate,
      watchRevocation: knowledgeAuthorityWatch(
        runtime,
        { assertCurrent, revalidate, watchRevocation: plugin.watchRevocation },
        {
          sessions: [initial.rootSessionId],
          dispatches: [dispatchId],
          botId: initial.audience.botId,
          remote: true,
          environmentId: server.environmentId
        }
      )
    })
    const context = await readRemoteKnowledgeContext(
      runtime,
      {
        at: Date.now(),
        includeIndex: true,
        initialContext: true,
        includeRecall: false,
        contextKey: federatedKnowledgeLaunchIndexKey(dispatchId),
        message: ''
      },
      authority
    )
    preparing = false
    authority.signal = undefined
    assertCurrent()
    return context ? { ...context, assertCurrent, revalidate: authority.revalidate } : null
  } catch {
    return null
  }
}
