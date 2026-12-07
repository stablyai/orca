import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { optionalApprovedKnowledgePlugin } from './knowledge-plugin-authority'
import { botOfSession } from '../bots/bot-session-tabs'
import { knowledgeRemoteNativeContext } from './knowledge-remote-native-context'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'

export function knowledgeAutomaticFlushEnabled(runtime: OrcaRuntimeService) {
  return (sessionId: string): boolean => {
    if (knowledgeRemoteNativeContext(runtime, sessionId)) {
      return true
    }
    if (!optionalApprovedKnowledgePlugin()) {
      return false
    }
    if (botOfSession(runtime.bots, sessionId)) {
      return true
    }
    if (!isOrcaSessionId(sessionId)) {
      return false
    }
    const store = readAgentSessionRecordStore()
    if (!store?.getRecord(sessionId)) {
      return false
    }
    const db = runtime.getOrchestrationDb()
    const party = resolveOrcaSessionParty(sessionId, db, store)
    const dispatch = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
    return (
      dispatch !== null &&
      dispatch !== undefined &&
      parseKnowledgeDelegation(dispatch.knowledge_audience) !== null
    )
  }
}
