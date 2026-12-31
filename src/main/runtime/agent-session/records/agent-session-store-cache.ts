import { setUnreadableRecord } from './agent-session-store-state'
import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isDeepStrictEqual } from 'node:util'
import { sessionCrewChanges } from '../../orchestration/crew/crew-changes'
import { agentSessionTabTableFromStored } from './agent-session-tab-table'
import {
  applyAgentSessionStoreCommand,
  type AgentSessionStoreCommand
} from './agent-session-store-command'
import { attributeAgentSessionRuntime } from './agent-session-runtime-attribution'
import {
  agentSessionStoreRowChanges,
  type AgentSessionStoreRowWrites
} from '../../../native-chat/agent-session-journal/writing/journal-writer-store-row-changes'
import { addAgentSessionPastConversations } from './agent-session-past-conversations'
import type { AgentSessionStoreState } from './agent-session-store-state'
import { changesAgentSenderIdentity } from './agent-session-sender-identity-revision'
import {
  isReadableAgentSessionStoreOperation,
  isReadableAgentSessionStoreRecord
} from './agent-session-store-row-rules'

/** Acknowledgements preserve the writer's installed lease and explicit recovery verdicts. */
export function applyAgentSessionStoreCacheRows(
  draft: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites
): void {
  for (const [id, json] of writes.records.upsert) {
    const saved: unknown = JSON.parse(json)
    let past = draft.records.get(id)?.pastConversations
    if (writes.move === id) {
      past ??= draft.unreadableRecords.get(id)?.conversation?.pastConversations
      draft.unreadableRecords = new Map(draft.unreadableRecords)
      draft.unreadableRecords.delete(id)
    }
    if (!isReadableAgentSessionStoreRecord(id, saved)) {
      if (writes.move !== id) {
        throw new Error('the writer returned an unreadable record')
      }
      draft.records.delete(id)
      setUnreadableRecord(draft, id, saved, past)
      continue
    }
    draft.records.set(id, {
      ...decodePersistedAgentSessionRecord(saved).record,
      ...(past ? { pastConversations: past } : {})
    })
  }
  for (const [id, added] of writes.pastConversations) {
    draft.records.set(id, addAgentSessionPastConversations(draft.records.get(id)!, added))
  }
  for (const id of writes.records.remove) {
    draft.records.delete(id)
    if (draft.unreadableRecords.has(id)) {
      draft.unreadableRecords = new Map(draft.unreadableRecords)
      draft.unreadableRecords.delete(id)
    }
  }
  for (const [key, json] of writes.operations.upsert) {
    const saved: unknown = JSON.parse(json)
    if (!isReadableAgentSessionStoreOperation(key, saved)) {
      throw new Error('the writer returned an unreadable operation')
    }
    draft.operations.set(key, saved)
  }
  for (const key of writes.operations.remove) {
    draft.operations.delete(key)
  }
  if (writes.retiredClaimKeys !== null) {
    draft.retiredClaimKeys = writes.retiredClaimKeys
  }
  if (writes.sessionTabs !== null) {
    const prior = draft.sessionTabs
    if (writes.sessionTabs.recorded) {
      const backgroundIds = new Set(prior?.backgroundSessionIds() ?? [])
      if (writes.sessionTabs.background) {
        for (const id of writes.sessionTabs.background.remove) {
          backgroundIds.delete(id)
        }
        for (const id of writes.sessionTabs.background.add) {
          backgroundIds.add(id)
        }
      }
      draft.sessionTabs = agentSessionTabTableFromStored(
        writes.sessionTabs.tabs.map(({ tabId, sessionId }) => [tabId, sessionId]),
        {
          ids: [...backgroundIds],
          backfilled:
            writes.sessionTabs.backgroundBackfilled || (prior?.backgroundBackfilled ?? false)
        }
      )
    } else {
      draft.sessionTabs = null
    }
  }
}

/** Only moves and their deletion replace the shared map of unreadable rows. */
export function copyAgentSessionStoreCache(state: AgentSessionStoreState): AgentSessionStoreState {
  return {
    ...state,
    records: new Map(state.records),
    operations: new Map(state.operations),
    retiredClaimKeys: [...state.retiredClaimKeys],
    sessionTabs: state.sessionTabs?.clone() ?? null
  }
}

/** Decode every acknowledgement before atomically adopting only its keys. */
export function prepareAgentSessionStoreCachePatch(
  published: AgentSessionStoreState,
  acknowledgements: readonly AgentSessionStoreRowWrites[]
) {
  const recordIds = new Set<string>()
  const operationKeys = new Set<string>()
  for (const rows of acknowledgements) {
    rows.records.upsert.forEach(([id]) => recordIds.add(id))
    rows.records.remove.forEach((id) => recordIds.add(id))
    rows.operations.upsert.forEach(([key]) => operationKeys.add(key))
    rows.operations.remove.forEach((key) => operationKeys.add(key))
  }
  const before: AgentSessionStoreState = {
    ...published,
    records: new Map(
      [...recordIds].flatMap((id) => {
        const row = published.records.get(id)
        return row ? [[id, row] as const] : []
      })
    ),
    operations: new Map(
      [...operationKeys].flatMap((key) => {
        const row = published.operations.get(key)
        return row ? [[key, row] as const] : []
      })
    )
  }
  const next = {
    ...before,
    records: new Map(before.records),
    operations: new Map(before.operations)
  }
  for (const rows of acknowledgements) {
    applyAgentSessionStoreCacheRows(next, rows)
  }
  for (const [id, row] of next.records) {
    const prior = before.records.get(id)
    if (prior && isDeepStrictEqual(prior, row)) {
      next.records.set(id, prior)
    }
  }
  for (const [key, row] of next.operations) {
    const prior = before.operations.get(key)
    if (prior && isDeepStrictEqual(prior, row)) {
      next.operations.set(key, prior)
    }
  }
  if (before.unreadableRecords !== next.unreadableRecords) {
    // A move or delete is a standalone command, including when only an observed row changed.
    if (acknowledgements.length !== 1) {
      throw new Error('unexpected grouped move')
    }
    return { before, next, writes: acknowledgements[0] }
  }
  return { before, next, writes: agentSessionStoreRowChanges(before, next) }
}

export function adoptAgentSessionStoreCachePatch(
  published: AgentSessionStoreState,
  next: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites
): void {
  published.unreadableRecords = next.unreadableRecords
  for (const [id] of writes.records.upsert) {
    const row = next.records.get(id)
    if (row) {
      published.records.set(id, row)
    } else {
      published.records.delete(id)
    }
  }
  for (const id of writes.records.remove) {
    published.records.delete(id)
  }
  for (const [key] of writes.operations.upsert) {
    published.operations.set(key, next.operations.get(key)!)
  }
  for (const key of writes.operations.remove) {
    published.operations.delete(key)
  }
  if (writes.sessionTabs !== null) {
    published.sessionTabs = next.sessionTabs
  }
  if (writes.retiredClaimKeys !== null) {
    published.retiredClaimKeys = next.retiredClaimKeys
  }
}

export function notifyAgentSessionStoreCacheChanges(
  before: AgentSessionStoreState,
  after: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites
): void {
  // Nobody to tell: build no scope.
  if (!sessionCrewChanges.hasListeners()) {
    return
  }
  const topologyChanged =
    writes.sessionTabs !== null ||
    writes.records.remove.length > 0 ||
    writes.records.upsert.some(([id]) => {
      const previous = before.records.get(id)
      const next = after.records.get(id)
      return (
        !previous ||
        !next ||
        previous.lease.claimStatus !== next.lease.claimStatus ||
        previous.provider !== next.provider ||
        !isDeepStrictEqual(previous.location, next.location) ||
        !isDeepStrictEqual(previous.conversationCommand, next.conversationCommand)
      )
    })
  // A same-text user rename changes how a fork's divider names its source, so it counts.
  const renamed = writes.records.upsert
    .filter(([id]) => {
      const previous = before.records.get(id)
      const next = after.records.get(id)
      return (
        previous?.conversationName !== next?.conversationName ||
        previous?.conversationNameSource !== next?.conversationNameSource
      )
    })
    .map(([id]) => id)
  if (topologyChanged) {
    const affected = new Set([...writes.records.remove, ...writes.records.upsert.map(([id]) => id)])
    if (writes.sessionTabs) {
      for (const id of [
        ...(before.sessionTabs?.sessionIds() ?? []),
        ...(after.sessionTabs?.sessionIds() ?? [])
      ]) {
        if (before.sessionTabs?.tabIdFor(id) !== after.sessionTabs?.tabIdFor(id)) {
          affected.add(id)
        }
      }
    }
    sessionCrewChanges.notify(
      Object.assign(new Set(['records'] as const), {
        recordIds: [...affected],
        trafficAddresses: new Set([...affected].map((id) => `orca_session_id:${id}`))
      })
    )
  } else if (renamed.length) {
    sessionCrewChanges.notify(Object.assign(new Set(['names'] as const), { recordIds: renamed }))
  }
}

export function applyReadOnlyRestartStoreCommand(
  published: AgentSessionStoreState,
  command: Extract<AgentSessionStoreCommand, { kind: 'restart' }>
) {
  const next = copyAgentSessionStoreCache(published)
  const result = applyAgentSessionStoreCommand(next, command)
  attributeAgentSessionRuntime(published, next)
  if (result instanceof Map) {
    for (const id of result.keys()) {
      result.set(id, next.records.get(id))
    }
  }
  return { next, result, writes: agentSessionStoreRowChanges(published, next) }
}

export function agentSessionStoreCacheChanges(
  before: AgentSessionStoreState,
  after: AgentSessionStoreState,
  writes: AgentSessionStoreRowWrites
) {
  return {
    senderIdentity: changesAgentSenderIdentity(before, after, writes),
    lineage:
      writes.records.remove.length > 0 ||
      writes.records.upsert.some(
        ([id]) =>
          !isDeepStrictEqual(
            before.records.get(id)?.conversationCommand,
            after.records.get(id)?.conversationCommand
          )
      ),
    deaths: writes.records.upsert.flatMap(([id]) => {
      const death = after.records.get(id)?.lease.deathEvidence
      return death && !isDeepStrictEqual(before.records.get(id)?.lease.deathEvidence, death)
        ? [id]
        : []
    })
  }
}
