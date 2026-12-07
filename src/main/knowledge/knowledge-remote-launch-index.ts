import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { getRemotePlacement } from '../runtime/orchestration/db/remote-owned/remote-placement-hold'
import { knowledgeDigest } from './knowledge-record-codec'

export function remoteKnowledgeLaunchIndexKey(taskId: string, requestKey: string): string {
  return knowledgeDigest(JSON.stringify([taskId, requestKey]))
}

export function federatedKnowledgeLaunchIndexKey(dispatchId: string): string {
  return knowledgeDigest(dispatchId)
}

export function retainedKnowledgeLaunchIndexKey(
  db: OrchestrationDb,
  descriptor: {
    route: 'remote-owned' | 'federated'
    dispatchId: string
    rootDispatchId: string
  }
): string | undefined {
  if (descriptor.dispatchId !== descriptor.rootDispatchId) {
    return undefined
  }
  if (descriptor.route === 'federated') {
    return federatedKnowledgeLaunchIndexKey(descriptor.dispatchId)
  }
  const record = getRemoteDispatch(db, descriptor.dispatchId)
  const placement = record ? getRemotePlacement(db, record.task_id) : undefined
  return placement?.dispatch_id === descriptor.dispatchId
    ? remoteKnowledgeLaunchIndexKey(placement.task_id, placement.request_key)
    : undefined
}
