import type { OrchestrationDb } from '../db/orchestration-db'
import type { RuntimeAgentOrchestrationDependencies } from './runtime-agent-orchestration-projection'
import {
  createCanonicalSessionPaneResolver,
  type AgentSessionRecordReader
} from '../addressing/session-lineage/structured-session-lineage'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'

export function createOrchestrationProjectionScope(
  db: OrchestrationDb | null,
  deps: RuntimeAgentOrchestrationDependencies,
  now = Date.now()
) {
  const tasks = new Map<string, ReturnType<OrchestrationDb['getTask']>>()
  const runs = new Map<string, ReturnType<OrchestrationDb['getRun']>>()
  const panes = new Map<string, ReturnType<OrchestrationDb['runsBoundToPane']>>()
  const records = deps.getSessionRecords()
  const resolve = createCanonicalSessionPaneResolver(records)
  return {
    now,
    records,
    resolve,
    sessionDispatches: (sessions?: readonly string[]) => {
      const destinations = new Map<
        string,
        ReturnType<OrchestrationDb['listSessionDispatchesForPresentation']>[number]
      >()
      const add = (
        candidate: ReturnType<OrchestrationDb['listSessionDispatchesForPresentation']>[number]
      ) => {
        const sessionId = candidate.dispatch.assignee_orca_session_id
        if (!sessionId) {
          return
        }
        const paneKey = resolve(sessionId)
        const previous = destinations.get(paneKey)
        const active =
          candidate.dispatch.status === 'pending' || candidate.dispatch.status === 'dispatched'
        const previousActive =
          previous?.dispatch.status === 'pending' || previous?.dispatch.status === 'dispatched'
        if (
          !previous ||
          (active && !previousActive) ||
          (active === previousActive && candidate.order > previous.order)
        ) {
          destinations.set(paneKey, candidate)
        }
      }
      for (const candidate of db?.listSessionDispatchesForPresentation(now, sessions) ?? []) {
        add(candidate)
      }
      const openSessions = openSessionIds(records, sessions)
      for (const candidate of db?.listLineageSessionDispatches?.(openSessions) ?? []) {
        add(candidate)
      }
      return destinations
    },
    resolveTerminal: (storedHandle: string | null | undefined, storedPaneKey: string | null) =>
      resolveLivePane(deps, storedHandle, storedPaneKey),
    task: (id: string, run: string) => {
      const key = `${run}:${id}`
      if (!tasks.has(key)) {
        tasks.set(key, db?.getTask?.(id, run))
      }
      return tasks.get(key)
    },
    run: (id: string) => {
      if (!runs.has(id)) {
        runs.set(id, db?.getRun?.(id))
      }
      return runs.get(id)
    },
    paneRuns: (id: string) => {
      if (!panes.has(id)) {
        panes.set(id, db?.runsBoundToPane?.(id) ?? [])
      }
      return panes.get(id) ?? []
    }
  }
}

/** Open chat sessions, following /clear predecessors so an old worker session still matches its tab. */
function openSessionIds(
  records: AgentSessionRecordReader | null,
  sessions?: readonly string[]
): string[] {
  if (!records) {
    return []
  }
  const listed = records.listVisibleSessionIds?.()
  const visibility = listed ? undefined : records.getVisibleSessionTabIndex?.()
  const seeds = [
    ...(listed ?? (visibility?.present ? visibility.sessionIds : [])),
    ...(records.listBackgroundSessionIds?.() ?? [])
  ]
  if (seeds.length === 0) {
    return []
  }
  const open = new Set<string>()
  const pending = [...seeds]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (open.has(id)) {
      continue
    }
    open.add(id)
    pending.push(...(records.listClearedFrom?.(id) ?? []))
  }
  return sessions ? [...open].filter((id) => sessions.includes(id)) : [...open]
}

/** Never publish stale process-local handles; re-resolve the durable pane key, retaining it while offline so restored rows can nest again. */
function resolveLivePane(
  deps: RuntimeAgentOrchestrationDependencies,
  storedHandle: string | null | undefined,
  storedPaneKey: string | null
): { handle?: string; paneKey?: string } {
  // Structured mailbox panes are credentials, including stale rows with no current public proof.
  if (isStructuredWorkerHandle(storedHandle)) {
    return {}
  }
  if (storedHandle && deps.getWorktreeId(storedHandle) !== null) {
    return {
      handle: storedHandle,
      paneKey: deps.getPaneKey(storedHandle) ?? storedPaneKey ?? undefined
    }
  }
  if (storedPaneKey?.startsWith('structured-agent-session-')) {
    return {}
  }
  if (!storedPaneKey) {
    return {}
  }
  const liveHandle = deps.getHandleForPaneKey(storedPaneKey)
  if (isStructuredWorkerHandle(liveHandle)) {
    return {}
  }
  if (!liveHandle) {
    return { paneKey: storedPaneKey }
  }
  return { handle: liveHandle, paneKey: deps.getPaneKey(liveHandle) ?? storedPaneKey }
}
