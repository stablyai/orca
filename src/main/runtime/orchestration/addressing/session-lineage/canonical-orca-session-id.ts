import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  clearedInto,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from './structured-session-lineage'

type ClearLineageReader = Pick<
  AgentSessionRecordReader,
  'listRecords' | 'lineageRevision' | 'listClearedFrom' | 'latestClearedFrom'
>

/** Address by the /clear root to preserve Runs and mail; without records, retain the supplied id. */
export function canonicalOrcaSessionId(
  orcaSessionId: OrcaSessionId,
  store: ClearLineageReader | null = readAgentSessionRecordStore()
): OrcaSessionId {
  return createCanonicalOrcaSessionResolver(store)(orcaSessionId)
}

/** A chat row's Orca session ID: its conversation's /clear root, from one lineage index. */
export function createChatOrcaSessionIdResolver(
  store: ClearLineageReader | null = readAgentSessionRecordStore()
): (sessionId: string) => string {
  const root = createCanonicalOrcaSessionResolver(store)
  return (sessionId) => (isOrcaSessionId(sessionId) ? root(sessionId) : sessionId)
}

/** Clear edges per lineage revision: mail checks ask per message, and must not rescan every record each time. */
const clearEdgesByRevision = new WeakMap<object, ReadonlyMap<string, string>>()

export function createCanonicalOrcaSessionResolver(
  store: ClearLineageReader | null
): (id: OrcaSessionId) => OrcaSessionId {
  if (!store) {
    return (id) => id
  }
  if (store.latestClearedFrom) {
    return (id) =>
      canonicalOrcaSessionFromPredecessor(
        id,
        (session) => store.latestClearedFrom!(session) ?? undefined
      )
  }
  if (store.listClearedFrom) {
    return (id) =>
      canonicalOrcaSessionFromPredecessor(id, (session) => store.listClearedFrom!(session).at(-1))
  }
  const revision = store.lineageRevision?.()
  let clearedFrom = revision ? clearEdgesByRevision.get(revision) : undefined
  if (!clearedFrom) {
    const edges = new Map<string, string>()
    for (const record of store.listRecords()) {
      const next = clearedInto(record)
      if (next) {
        edges.set(next, record.sessionId)
      }
    }
    clearedFrom = edges
    if (revision) {
      clearEdgesByRevision.set(revision, edges)
    }
  }
  const edges = clearedFrom
  return (id) => canonicalOrcaSessionFromEdges(id, edges)
}

export function canonicalOrcaSessionFromEdges(
  orcaSessionId: OrcaSessionId,
  clearedFrom: ReadonlyMap<string, string>
): OrcaSessionId {
  return canonicalOrcaSessionFromPredecessor(orcaSessionId, (id) => clearedFrom.get(id))
}

function canonicalOrcaSessionFromPredecessor(
  orcaSessionId: OrcaSessionId,
  predecessor: (id: string) => string | undefined
): OrcaSessionId {
  // The visited set bounds corrupt chains; valid clear lineage is acyclic.
  let root: string = orcaSessionId
  const earlier = new Set([root])
  let prior = predecessor(root)
  while (prior && !earlier.has(prior)) {
    earlier.add(prior)
    root = prior
    prior = predecessor(root)
  }
  // Record ids are minted as Orca session ids; one that is not cannot name the conversation.
  return isOrcaSessionId(root) ? root : orcaSessionId
}
