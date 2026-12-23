import { isEquivalentPaneKey } from '../orchestration/db/pane-key-match'
import { isStructuredWorkerHandle } from '../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { readOrchestrationCacheExternalVersion } from '../orchestration/db/cache-revisions/orchestration-cache-revisions'
import {
  agentSenderExecutionKey as executionKey,
  agentSenderPaneFacts as paneFacts
} from './agent-sender-execution-facts'
import type { AgentSenderPane } from './agent-sender-live-panes'
import {
  clearAgentSenderDirtyKeys,
  readAgentSenderDirtyKeys,
  trackAgentSenderHistoryKeys,
  releaseAgentSenderHistoryKeys
} from './runtime-agent-sender-history-triggers'
import { AgentSenderLineageGraph } from './runtime-agent-sender-lineage'
import {
  AGENT_SENDER_PANE_READS,
  holdsWorker,
  readWorkerHistoryLineageDispatches,
  readWorkerHistoryOwnedResources,
  readWorkerHistoryPaneSlices,
  type PaneSlice,
  type RemoteWorker,
  type WorkerHistoryDispatchRow,
  type WorkerHistoryOwnedResourceRow
} from './runtime-agent-sender-worker-history-queries'

export { AGENT_SENDER_PANE_READS }

/** An identity (`dispatch:<id>`, or an earlier handle of that worker) located in a live pane. */
export type AgentSenderWorker = { identity: string; paneKey: string; dispatchActor?: true }
export type AgentSenderWorkers = { workers: AgentSenderWorker[]; remote: RemoteWorker[] }

type DispatchEntry = { parent: string | null; rows: AgentSenderWorker[] }
export type AgentSenderHistoryWork = {
  lineageReads: number
  paneReads: number
  lineageVisits?: number
}

/** Live workers' sender history, kept between builds: a write re-reads only the panes and
 *  Dispatch lineages its keys reach. A commit from another connection, which no trigger sees,
 *  rebuilds everything via batched queries. */
export class AgentSenderWorkerHistory {
  private readonly slices = new Map<string, PaneSlice>()
  private readonly graph = new AgentSenderLineageGraph<
    WorkerHistoryDispatchRow,
    WorkerHistoryOwnedResourceRow
  >()
  private dataVersion: unknown
  private cold = true
  private result: AgentSenderWorkers = { workers: [], remote: [] }

  read(
    db: OrchestrationDb,
    panes: readonly AgentSenderPane[],
    work: AgentSenderHistoryWork
  ): AgentSenderWorkers {
    const dirty = readAgentSenderDirtyKeys(db)
    const version = readOrchestrationCacheExternalVersion(db.db, 'agent_sender_history')
    if (version !== this.dataVersion) {
      this.reset()
      this.dataVersion = version
    }
    const live = new Map(panes.map((pane) => [pane.paneKey, pane]))
    for (const key of this.slices.keys()) {
      if (!live.has(key)) {
        dirty.add(`p:${key}`)
      }
    }
    for (const pane of panes) {
      if (this.slices.get(pane.paneKey)?.facts !== paneFacts(pane)) {
        dirty.add(`p:${pane.paneKey}`)
      }
    }
    if (dirty.size > 0 || this.cold) {
      const previous = this.cold
        ? undefined
        : new Set([
            ...[...this.slices.keys()].map((key) => `p:${key}`),
            ...[...this.graph.keys()].map((id) => `d:${id}`)
          ])
      try {
        this.update(db, panes, live, dirty, work)
        this.cold = false
        if (db.db.isTransaction) {
          // A write that may yet roll back is never kept: the next build starts cold.
          this.reset()
        } else {
          trackAgentSenderHistoryKeys(db, this.slices.keys(), this.graph.keys(), previous)
          clearAgentSenderDirtyKeys(db)
        }
      } catch (error) {
        // Nothing consumed: the next build starts cold and still sees every pending key.
        this.reset()
        throw error
      }
    }
    return this.result
  }

  sizeForTest() {
    return {
      entries: this.graph.sizeForTest().nodes,
      dependencies: this.graph.sizeForTest().nodes + this.slices.size
    }
  }

  graphSizeForTest() {
    return this.graph.sizeForTest()
  }

  release(db: OrchestrationDb | null): void {
    this.reset()
    this.result = { workers: [], remote: [] }
    if (db) {
      releaseAgentSenderHistoryKeys(db)
    }
  }

  private reset(): void {
    this.slices.clear()
    this.graph.clear()
    this.dataVersion = undefined
    this.cold = true
  }

  private update(
    db: OrchestrationDb,
    panes: readonly AgentSenderPane[],
    live: Map<string, AgentSenderPane>,
    dirty: Set<string>,
    work: AgentSenderHistoryWork
  ): void {
    let changed = this.cold
    const dirtyPanes: AgentSenderPane[] = []
    for (const key of dirty) {
      if (!key.startsWith('p:')) {
        continue
      }
      changed = true
      const paneKey = key.slice(2)
      this.slices.delete(paneKey)
      const pane = live.get(paneKey)
      if (pane) {
        dirtyPanes.push(pane)
      }
    }
    for (const [paneKey, slice] of readWorkerHistoryPaneSlices(db, dirtyPanes, (count) => {
      work.paneReads += count
    })) {
      this.slices.set(paneKey, slice)
    }
    const visit = () => {
      if (work.lineageVisits !== undefined) {
        work.lineageVisits++
      }
    }
    const dispatches = [...dirty].filter((key) => key.startsWith('d:')).map((key) => key.slice(2))
    changed = this.graph.invalidate(dispatches, visit) || changed
    // A write no pane or lineage here read changes nothing: the last result stands.
    if (!changed) {
      return
    }
    const former = new Map(panes.flatMap((pane) => this.slices.get(pane.paneKey)?.former ?? []))
    const onLineageRead = () => {
      work.lineageReads++
    }
    this.graph.retain(
      [...this.slices.values()].flatMap((slice) => slice.candidates),
      {
        dispatches: (ids, recursive) =>
          readWorkerHistoryLineageDispatches(db, ids, recursive, onLineageRead),
        ownedResources: (ids) => readWorkerHistoryOwnedResources(db, ids, onLineageRead)
      },
      visit
    )
    const executions = new Map<string, AgentSenderPane | null>()
    for (const pane of panes) {
      const key = executionKey(pane.processIncarnation, pane.hostScope)
      if (key) {
        executions.set(key, executions.has(key) ? null : pane)
      }
    }
    const workers: AgentSenderWorker[] = []
    const seen = new Set<string>()
    for (const pane of panes) {
      // Earlier Dispatches a follow-up continued, back to each lineage's first.
      for (let pending = [...(this.slices.get(pane.paneKey)?.candidates ?? [])]; ;) {
        const id = pending.pop()
        if (id === undefined) {
          break
        }
        if (seen.has(id)) {
          continue
        }
        seen.add(id)
        const entry = this.entry(id, live, executions, former)
        workers.push(...entry.rows)
        if (entry.parent) {
          pending.push(entry.parent)
        }
      }
    }
    this.result = {
      workers,
      remote: panes.flatMap((pane) => this.slices.get(pane.paneKey)?.remote ?? [])
    }
  }

  private entry(
    id: string,
    live: Map<string, AgentSenderPane>,
    executions: Map<string, AgentSenderPane | null>,
    former: Map<string, WorkerHistoryOwnedResourceRow>
  ): DispatchEntry {
    const row = this.graph.row(id)
    const resource = this.graph.resource(id) ?? former.get(id)
    const rows: AgentSenderWorker[] = []
    const sourceKey = row && executionKey(row.process_incarnation, row.host_scope)
    const exact = sourceKey ? executions.get(sourceKey) : undefined
    const sourceResource =
      resource && sourceKey === executionKey(resource.process_incarnation, resource.host_scope)
    const pane = sourceResource ? live.get(resource.pane_key ?? '') : exact
    const runs =
      row &&
      !row.assignee_orca_session_id &&
      exact &&
      pane === exact &&
      row.launch_token_hash &&
      row.launch_token_hash === pane.launchTokenHash &&
      isEquivalentPaneKey(row.assignee_pane_key ?? '', pane.paneKey) &&
      (sourceResource
        ? holdsWorker(resource, pane)
        : row.assignee_handle === pane.handle &&
          (row.status === 'pending' || row.status === 'dispatched'))
    if (pane && runs) {
      rows.push({ identity: `dispatch:${id}`, paneKey: pane.paneKey, dispatchActor: true })
      if (row.assignee_handle && !isStructuredWorkerHandle(row.assignee_handle)) {
        rows.push({ identity: row.assignee_handle, paneKey: pane.paneKey, dispatchActor: true })
      }
    }
    return { parent: row?.follow_up_of_dispatch_id ?? null, rows }
  }
}
