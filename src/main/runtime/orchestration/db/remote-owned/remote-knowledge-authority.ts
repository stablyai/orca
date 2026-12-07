import {
  parseKnowledgeDelegation,
  type KnowledgeDelegation
} from '../../../../../shared/knowledge/knowledge-delegation'
import type { OrchestrationDb } from '../orchestration-db'
import {
  getRemoteDispatch,
  isRemoteDispatchActive,
  isRemoteDispatchTerminal
} from './remote-dispatch-records'
import { getRemoteRunLink, remoteRunLinkPinMatches, type RemoteServerPin } from './remote-run-links'

export function readProvenRemoteKnowledgeDelegation(
  db: OrchestrationDb,
  dispatchId: string,
  runId: string
): KnowledgeDelegation | null {
  const record = db.db
    .prepare(
      'SELECT knowledge_audience FROM remote_dispatches WHERE dispatch_id = ? AND run_id = ? AND asker_proven = 1'
    )
    .get(dispatchId, runId)
  const value = record?.knowledge_audience
  if (value !== null && value !== undefined && typeof value !== 'string') {
    throw new Error('Remote Knowledge delegation has an invalid stored representation')
  }
  return parseKnowledgeDelegation(value)
}

export function captureRemoteKnowledgeAuthority(
  db: OrchestrationDb,
  target: {
    conversationId: string
    dispatchId: string
    peerRunId: string
    rootDispatchId?: string
  },
  server: RemoteServerPin
): { delegation: KnowledgeDelegation; assertCurrent: () => void } {
  const record = getRemoteDispatch(db, target.dispatchId)
  const root = getRemoteDispatch(db, target.rootDispatchId ?? target.dispatchId)
  const link = getRemoteRunLink(db, target.conversationId)
  const delegation = link
    ? readProvenRemoteKnowledgeDelegation(
        db,
        target.rootDispatchId ?? target.dispatchId,
        link.run_id
      )
    : null
  if (!record || !root || !link || !delegation) {
    throw new Error('Remote worker has no captured Knowledge authority')
  }
  const assertCurrent = () => {
    const currentLink = getRemoteRunLink(db, target.conversationId)
    const current = getRemoteDispatch(db, target.dispatchId)
    const currentRoot = getRemoteDispatch(db, root.dispatch_id)
    if (
      !currentLink ||
      currentLink.state !== 'open' ||
      currentLink.peer_run_id !== target.peerRunId ||
      !remoteRunLinkPinMatches(currentLink, server) ||
      !remoteRunLinkPinMatches(link, currentLink) ||
      !current ||
      current.conversation_id !== link.conversation_id ||
      current.run_id !== link.run_id ||
      current.environment_id !== link.environment_id ||
      !currentRoot ||
      currentRoot.conversation_id !== link.conversation_id ||
      currentRoot.run_id !== link.run_id ||
      currentRoot.asker_proven !== 1 ||
      currentRoot.knowledge_audience !== root.knowledge_audience ||
      currentRoot.stop_owed !== 0 ||
      currentRoot.stop_count !== root.stop_count ||
      current.knowledge_audience !== record.knowledge_audience ||
      current.stop_owed !== 0 ||
      current.stop_count !== record.stop_count ||
      current.task_settled_here !== 0 ||
      !isRemoteDispatchActive(current) ||
      isRemoteDispatchTerminal(current)
    ) {
      throw new Error('Remote Knowledge worker or pairing changed or was revoked')
    }
  }
  assertCurrent()
  return { delegation, assertCurrent }
}
