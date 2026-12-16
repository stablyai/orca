import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader,
  type LineageRunningSession,
  type RunningStructuredSession
} from '../../addressing/session-lineage/structured-session-lineage'
import { captureStructuredWorkerTabVisibility } from './structured-worker-custody'
import type { StructuredWorkerIdentity } from './structured-worker-identity'

/** A worker this runtime holds, with the session running it now (a `/clear` may have moved it). */
export type StructuredWorkerAuthority = {
  identity: StructuredWorkerIdentity
  running: RunningStructuredSession
}

export type StructuredWorkerReadContext = {
  resolveSession: (sessionId: string) => LineageRunningSession
  visibility: ReturnType<typeof captureStructuredWorkerTabVisibility>
  /** Per-read-context memo so repeated handle checks in one projection pass hit SQLite once. */
  readAuthority?: (
    db: OrchestrationDb | null | undefined,
    handle: string,
    compute: () => StructuredWorkerAuthority | null
  ) => StructuredWorkerAuthority | null
}

export function captureAgentSessionRecordInputs(
  source: AgentSessionRecordReader | null
): AgentSessionRecordReader | null {
  const facts = new Map<
    string,
    { record: AgentSessionConversationView | null } | { error: unknown }
  >()
  return source
    ? {
        ...source,
        getRecord: (id) => {
          let fact = facts.get(id)
          if (!fact) {
            try {
              fact = { record: structuredClone(source.getRecord(id)) }
            } catch (error) {
              fact = { error }
            }
            facts.set(id, fact)
          }
          if ('error' in fact) {
            throw fact.error
          }
          return fact.record
        }
      }
    : null
}

export function captureStructuredWorkerReadInputs() {
  return {
    records: captureAgentSessionRecordInputs(readAgentSessionRecordStore()),
    visibility: captureStructuredWorkerTabVisibility()
  }
}

export function createStructuredWorkerReadContext(
  inputs = captureStructuredWorkerReadInputs()
): StructuredWorkerReadContext {
  const authoritiesByDb = new WeakMap<
    OrchestrationDb,
    Map<string, StructuredWorkerAuthority | null>
  >()
  const nullDbAuthorities = new Map<string, StructuredWorkerAuthority | null>()
  return {
    resolveSession: createLineageRunningSessionResolver(inputs.records),
    visibility: inputs.visibility,
    readAuthority: (db, handle, compute) => {
      let cache = db ? authoritiesByDb.get(db) : nullDbAuthorities
      if (!cache) {
        cache = new Map()
        if (db) {
          authoritiesByDb.set(db, cache)
        }
      }
      if (cache.has(handle)) {
        return cache.get(handle) ?? null
      }
      const value = compute()
      cache.set(handle, value)
      return value
    }
  }
}
