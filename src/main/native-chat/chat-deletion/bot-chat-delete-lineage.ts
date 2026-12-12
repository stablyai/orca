import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

// Bulk selections name their root. Check both directions in the live index, refusing ambiguous chains.
export function closedChatLineage(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'getConversation' | 'listClearedFrom'>,
  root: string
): { root: string; records: AgentSessionRecord[] } | null {
  const running = resolveLineageRunningSession(
    { getRecord: (id) => store.getConversation(id) },
    root
  )
  if (running.kind !== 'here') {
    return null
  }
  const records: AgentSessionRecord[] = []
  for (const [index, id] of running.lineage.entries()) {
    const incoming = store.listClearedFrom(id)
    const record = store.getRecord(id)
    if (
      !record ||
      (index === 0
        ? incoming.length !== 0
        : incoming.length !== 1 || incoming[0] !== running.lineage[index - 1])
    ) {
      return null
    }
    records.push(record)
  }
  return { root, records }
}

/** The chat a session belongs to: every record its /clear lineage shares, keyed by its first. */
export function chatLineage(
  store: AgentSessionRecordStore,
  sessionId: string
): { root: string; records: AgentSessionRecord[] } | null {
  if (!store.getRecord(sessionId)) {
    return null
  }
  const resolve = createCanonicalOrcaSessionResolver(conversationRecordReader(store))
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolve(id) : id)
  const root = rootOf(sessionId)
  return {
    root,
    records: store.listRecords().filter((record) => rootOf(record.sessionId) === root)
  }
}
