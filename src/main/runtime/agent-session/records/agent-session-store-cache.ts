import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isDeepStrictEqual } from 'node:util'
import { sessionCrewChanges } from '../../orchestration/crew/crew-changes'
import { agentSessionTabTableFromStored } from './agent-session-tab-table'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
import type { AgentSessionStoreState } from './agent-session-store-state'
import type { AgentSessionWorkspaceTabIndex } from './agent-session-workspace-tab-index'
import type {
  JournalWriterEffectResult,
  JournalWriterStoreResult
} from '../../../native-chat/agent-session-journal/journal-writer-effects'
import { agentSessionStoreRowChanges } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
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
    if (!isReadableAgentSessionStoreRecord(id, saved)) {
      throw new Error('the writer returned an unreadable record')
    }
    draft.records.set(id, decodePersistedAgentSessionRecord(saved).record)
  }
  for (const id of writes.records.remove) {
    draft.records.delete(id)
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
    draft.sessionTabs = writes.sessionTabs.recorded
      ? agentSessionTabTableFromStored(
          writes.sessionTabs.tabs.map(({ tabId, sessionId }) => [tabId, sessionId]),
          {
            ids: writes.sessionTabs.background ?? prior?.backgroundSessionIds() ?? [],
            backfilled:
              writes.sessionTabs.backgroundBackfilled || (prior?.backgroundBackfilled ?? false)
          }
        )
      : null
  }
}

/** Unreadable rows are derived at load and never written, so the draft shares them. */
export function copyAgentSessionStoreCache(state: AgentSessionStoreState): AgentSessionStoreState {
  return {
    ...state,
    records: new Map(state.records),
    operations: new Map(state.operations),
    retiredClaimKeys: [...state.retiredClaimKeys],
    sessionTabs: state.sessionTabs?.clone() ?? null
  }
}

export function requireAgentSessionStoreResult(
  result: JournalWriterEffectResult
): JournalWriterStoreResult {
  if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'store') {
    throw new Error('the writer returned a different store result')
  }
  return result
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
  return { before, next, recordIds, writes: agentSessionStoreRowChanges(before, next) }
}

export function adoptAgentSessionStoreCachePatch(
  published: AgentSessionStoreState,
  { before, next, writes, recordIds }: ReturnType<typeof prepareAgentSessionStoreCachePatch>,
  visibleTabs: AgentSessionWorkspaceTabIndex
): void {
  if (!writes) {
    return
  }
  for (const [id] of writes.records.upsert) {
    published.records.set(id, next.records.get(id)!)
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
  visibleTabs.apply(before, published, recordIds)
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
