import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import type { RemotePlacementRow } from '../runtime/orchestration/db/remote-owned/remote-placement-hold'
import { getRemotePlacement } from '../runtime/orchestration/db/remote-owned/remote-placement-hold'
import {
  getRemoteRunLink,
  remoteRunLinkPinMatches,
  remoteServerPin
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfSession } from '../bots/bot-session-tabs'
import { isBotOwnChat } from '../bots/bot-own-chat'
import { approvedKnowledgePlugin } from './knowledge-plugin-authority'
import { readRemoteKnowledgeContext } from './knowledge-remote-context-read'
import { remoteKnowledgeLaunchIndexKey } from './knowledge-remote-launch-index'

export async function prepareRemoteKnowledgeLaunchContext(
  runtime: OrcaRuntimeService,
  placement: RemotePlacementRow,
  server: OrchestrationWorkerServer
): Promise<{
  text: string
  writesEnabled: boolean
  assertCurrent: () => void
  revalidate: () => Promise<void>
} | null> {
  const initial = parseKnowledgeDelegation(placement.knowledge_audience)
  if (!initial) {
    return null
  }
  try {
    const plugin = approvedKnowledgePlugin()
    const db = runtime.getOrchestrationDb()
    const store = readAgentSessionRecordStore()
    const signal = AbortSignal.timeout(1000)
    let preparing = true
    const assertCurrent = () => {
      if (preparing) {
        signal.throwIfAborted()
      }
      plugin.assertCurrent()
      runtime.bots.assertEnabled()
      const current = getRemotePlacement(db, placement.task_id)
      const link = getRemoteRunLink(db, placement.conversation_id)
      const root = store?.getRecord(initial.rootSessionId)
      if (
        runtime.getOrchestrationDb() !== db ||
        !root ||
        !store ||
        !isBotOwnChat(root, db, store) ||
        botOfSession(runtime.bots, initial.rootSessionId)?.id !== initial.audience.botId ||
        current?.request_key !== placement.request_key ||
        current.send_attempt !== placement.send_attempt ||
        current.knowledge_audience !== placement.knowledge_audience ||
        current.conversation_id !== placement.conversation_id ||
        current.run_id !== placement.run_id ||
        current.environment_id !== placement.environment_id ||
        link?.state !== 'open' ||
        !remoteRunLinkPinMatches(link, remoteServerPin(server))
      ) {
        throw new Error('Knowledge launch context changed before delivery')
      }
    }
    const revalidate = async () => {
      assertCurrent()
      const currentServer = await runtime.resolveOrchestrationWorkerServer(server.environmentId)
      if (!remoteRunLinkPinMatches(remoteServerPin(currentServer), remoteServerPin(server))) {
        throw new Error('Knowledge launch pairing changed')
      }
      assertCurrent()
    }
    const authority = await pinKnowledgeStorageAuthority(knowledgeRuntime(), {
      audience:
        initial.audience.kind === 'owner-private'
          ? { ...initial.audience, sessionId: placement.task_id }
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
        contextKey: remoteKnowledgeLaunchIndexKey(placement.task_id, placement.request_key),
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
