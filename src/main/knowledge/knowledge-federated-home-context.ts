import {
  sameKnowledgeFederatedAudience,
  type KnowledgeFederatedOrigin
} from '../../shared/knowledge/knowledge-federated-origin'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { RemoteServerPin } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  continueKnowledgeDelegation,
  parseKnowledgeDelegation
} from '../../shared/knowledge/knowledge-delegation'

export function captureFederatedKnowledgeAuthority(
  db: OrchestrationDb,
  target: {
    dispatchId: string
    rootDispatchId?: string
    conversationId: string
    peerRunId: string
    runtimeEpoch?: string
    origin?: KnowledgeFederatedOrigin
  },
  server: RemoteServerPin
) {
  const id = target.rootDispatchId ?? target.dispatchId
  const dispatch = db.getDispatchContextById(id)
  const federation = db.getFederatedDispatch(id)
  const initial = parseKnowledgeDelegation(dispatch?.knowledge_audience)
  if (
    !dispatch ||
    !federation ||
    !initial ||
    target.conversationId !== id ||
    target.peerRunId !== dispatch.run_id ||
    !target.runtimeEpoch ||
    !target.origin ||
    target.origin.homeDispatchId !== id ||
    target.origin.homeRunId !== dispatch.run_id ||
    target.origin.runtimeEpoch !== target.runtimeEpoch ||
    target.origin.homePeerFingerprint !== server.home_fingerprint
  ) {
    throw new Error('Federated worker has no captured Knowledge audience')
  }
  const continuation = continueKnowledgeDelegation(target.origin.delegation, initial)
  if (!continuation || !sameKnowledgeFederatedAudience(target.origin.delegation, initial)) {
    throw new Error('Federated Knowledge audience does not match the home snapshot')
  }
  const descendant = target.dispatchId !== id
  const assertCurrent = () => {
    const current = db.getDispatchContextById(id)
    const remote = db.getFederatedDispatch(id)
    const worker = db.getWorkerDispatch(id)
    if (
      !current ||
      !['dispatched', ...(descendant ? ['completed', 'failed', 'circuit_broken'] : [])].includes(
        current.status
      ) ||
      (!descendant && current.capability_revoked_at !== null) ||
      current.consumer_generation !== dispatch.consumer_generation ||
      current.knowledge_audience !== dispatch.knowledge_audience ||
      db.isWorkerStopRequested(id) ||
      !worker ||
      !['ready', ...(descendant ? ['succeeded', 'failed'] : [])].includes(worker.state) ||
      remote?.environment_id !== server.environment_id ||
      remote.peer_fingerprint !== server.peer_fingerprint ||
      remote.remote_runtime_epoch !== target.runtimeEpoch ||
      remote.remote_runtime_epoch !== federation.remote_runtime_epoch
    ) {
      throw new Error('Federated Knowledge home authority changed or was revoked')
    }
  }
  assertCurrent()
  return { delegation: continuation, assertCurrent }
}
