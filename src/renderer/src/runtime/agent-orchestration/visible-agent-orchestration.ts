import type { AppState } from '@/store/types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import {
  isRestoredLineage,
  type AgentStatusEntry,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { orchestrationContextsEqual } from '@/store/slices/agent-status/orchestration/agent-status-orchestration-context'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  resolveStructuredAgentSessionOwner,
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs
} from '../native-chat/session-ownership/structured-agent-session-owner'
import {
  aliasKey,
  orchestrationRowWorkForTest,
  rowIdentities
} from './orchestration-row-identities'
import { remoteRowContexts, remoteRowContextsFor, rowOnHost } from './remote-row-orchestration'
import { terminalProvenance, terminalProvenanceVisits } from './terminal-provenance'

type Contexts = Record<string, AgentStatusOrchestrationContext>
export type VisibleOrchestrationState = WorktreeRuntimeOwnerState &
  Partial<
    Pick<
      AppState,
      | 'unifiedTabsByWorktree'
      | 'runtimeAgentOrchestrationByPaneKey'
      | 'remoteAgentOrchestrationByHost'
      | 'ptyIdsByTabId'
    >
  > & {
    agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry>
    tabsByWorktree?: Record<string, readonly { id: string; ptyId?: string | null }[]>
  }
const EMPTY: Record<string, never> = {}
// A row on a remote host reads that host's contexts first; the local map holds this computer's.
function storedContext(
  state: VisibleOrchestrationState,
  row: { key: string; host: string | null } | undefined,
  paneKey: string
): AgentStatusOrchestrationContext | undefined {
  const key = row?.key ?? paneKey
  const remote =
    row?.host && row.host !== LOCAL_EXECUTION_HOST_ID
      ? state.remoteAgentOrchestrationByHost?.[row.host]?.[key]
      : // A terminal a host runs here reads that host's context by this window's (mirrored) key.
        !row
        ? remoteRowContextsFor(state)[paneKey]
        : undefined
  return remote ?? state.runtimeAgentOrchestrationByPaneKey?.[key]
}
const producerByContext = new WeakMap<AgentStatusOrchestrationContext, string>()
export function orchestrationProducer(context: AgentStatusOrchestrationContext): string {
  return producerByContext.get(context) ?? LOCAL_EXECUTION_HOST_ID
}
export function recordOrchestrationProducer(
  context: AgentStatusOrchestrationContext,
  host: string
): void {
  producerByContext.set(context, host)
}
type FallbackOwners = {
  ownerState: WorktreeRuntimeOwnerState
  worktreeHosts: Map<string, string | null>
}
let cache:
  | {
      runtime: VisibleOrchestrationState['runtimeAgentOrchestrationByPaneKey']
      remote: VisibleOrchestrationState['remoteAgentOrchestrationByHost']
      status: VisibleOrchestrationState['agentStatusByPaneKey']
      terminals: ReturnType<typeof terminalProvenance>
      rows: ReturnType<typeof rowIdentities>
      fallbackOwners: FallbackOwners | null
      contexts: Contexts
    }
  | undefined
let visits = 0
export function visibleOrchestrationWorkForTest(): { visits: number; paneKeyEncodes: number } {
  const rows = orchestrationRowWorkForTest()
  return {
    visits: visits + terminalProvenanceVisits() + rows.visits,
    paneKeyEncodes: rows.paneKeyEncodes
  }
}

function sameStatusEmbeddedOrchestration(
  previous: VisibleOrchestrationState['agentStatusByPaneKey'],
  next: VisibleOrchestrationState['agentStatusByPaneKey']
): boolean {
  if (previous instanceof AcceptedAgentStatuses && next instanceof AcceptedAgentStatuses) {
    return next.sameEmbeddedOrchestration(previous)
  }
  return previous === next
}

function sameFallbackOwners(
  state: VisibleOrchestrationState,
  fallback: FallbackOwners | null
): boolean {
  if (!fallback || sameStructuredAgentSessionOwnerInputs(fallback.ownerState, state)) {
    return true
  }
  for (const [worktreeId, host] of fallback.worktreeHosts) {
    if (resolveStructuredAgentSessionOwner(state, worktreeId) !== host) {
      return false
    }
  }
  fallback.ownerState = snapshotStructuredAgentSessionOwnerInputs(state)
  return true
}

function projection(state: VisibleOrchestrationState): NonNullable<typeof cache> {
  const rows = rowIdentities(state)
  const terminals = terminalProvenance(state)
  const runtime = state.runtimeAgentOrchestrationByPaneKey
  const remote = state.remoteAgentOrchestrationByHost
  const status = state.agentStatusByPaneKey
  if (
    cache &&
    cache.runtime === runtime &&
    cache.remote === remote &&
    cache.terminals === terminals &&
    cache.rows === rows &&
    sameStatusEmbeddedOrchestration(cache.status, status) &&
    sameFallbackOwners(state, cache.fallbackOwners)
  ) {
    return cache
  }
  const { aliases, canonical } = rows
  const contexts: Contexts = Object.fromEntries([])
  const visibleKey = (key: string, host: string | null) => {
    if (!host) {
      return canonical.has(key) ? aliasKey('unknown', key) : key
    }
    const alias = aliases.get(aliasKey(host, key))
    // An identically spelled row from another runtime cannot satisfy this relationship.
    return (
      alias ?? (canonical.has(key) && canonical.get(key)?.host !== host ? aliasKey(host, key) : key)
    )
  }
  // A remote host names a parent by its own key; its mirrored row here is the parent shown.
  const parentKey = (key: string, host: string | null) =>
    (host && host !== LOCAL_EXECUTION_HOST_ID
      ? rowOnHost(host, key, rows, terminals)
      : undefined) ?? visibleKey(key, host)
  const adapt = (key: string, context: AgentStatusOrchestrationContext, host: string | null) => {
    visits++
    const actual = visibleKey(key, host)
    const parent = context.parentPaneKey ? parentKey(context.parentPaneKey, host) : undefined
    const restored = context.restoredParentPaneKey
      ? parentKey(context.restoredParentPaneKey, host)
      : undefined
    const next =
      parent === context.parentPaneKey && restored === context.restoredParentPaneKey
        ? context
        : { ...context, parentPaneKey: parent, restoredParentPaneKey: restored }
    const previous = cache?.contexts[actual]
    contexts[actual] =
      next !== context && previous && orchestrationContextsEqual(previous, next) ? previous : next
  }
  for (const [key, context] of Object.entries(runtime ?? EMPTY)) {
    adapt(key, context, producerByContext.get(context) ?? LOCAL_EXECUTION_HOST_ID)
  }
  // A remote context names only rows that host runs here; it never re-parents this computer's rows.
  for (const [row, context] of Object.entries(remoteRowContexts(remote, rows, terminals))) {
    visits++
    contexts[row] = context
  }
  let fallbackHosts: Map<string, string | null> | null = null
  const embedded = (entry: AgentStatusEntry, worktreeId = entry.worktreeId) => {
    visits++
    if (!entry?.orchestration?.parentPaneKey) {
      return
    }
    const row = canonical.get(entry.paneKey)
    const runtime = storedContext(state, row, entry.paneKey)
    if (
      runtime &&
      !isRestoredLineage(runtime) &&
      (!row || row.host === orchestrationProducer(runtime)) &&
      runtime.taskId === entry.orchestration.taskId &&
      runtime.dispatchId === entry.orchestration.dispatchId
    ) {
      // Matching graph facts already carry the context's producer, independently of execution routing.
      return
    }
    const tabId = parseAgentStatusPaneIdentity(entry.paneKey)?.tabId
    const terminalKey = worktreeId && tabId ? aliasKey(worktreeId, tabId) : null
    const tabHost = terminalKey ? terminals.hosts.get(terminalKey) : undefined
    const ptyHost = tabId ? terminals.ptys.get(tabId) : undefined
    const terminalHost =
      tabHost === undefined
        ? ptyHost
        : ptyHost === undefined || tabHost === ptyHost
          ? tabHost
          : null
    let host: string | null
    if (row) {
      host = row.host
    } else if (terminalHost !== undefined) {
      host = terminalHost
    } else if (!entry.connectionId && worktreeId) {
      host = resolveStructuredAgentSessionOwner(state, worktreeId)
      fallbackHosts ??= new Map()
      fallbackHosts.set(worktreeId, host)
    } else {
      host = null
    }
    if (parentKey(entry.orchestration.parentPaneKey, host) !== entry.orchestration.parentPaneKey) {
      adapt(entry.paneKey, entry.orchestration, host)
    }
  }
  if (status) {
    const embeddedEntries =
      status instanceof AcceptedAgentStatuses
        ? status.embeddedOrchestrationEntries()
        : status.values()
    for (const entry of embeddedEntries) {
      embedded(entry)
    }
  }
  const previous = cache?.contexts
  const equal =
    previous &&
    Object.keys(previous).length === Object.keys(contexts).length &&
    Object.keys(contexts).every((key) => previous[key] === contexts[key])
  let fallbackOwners: FallbackOwners | null = null
  if (fallbackHosts) {
    fallbackOwners = {
      ownerState: snapshotStructuredAgentSessionOwnerInputs(state),
      worktreeHosts: fallbackHosts
    }
  }
  cache = {
    runtime,
    remote,
    status,
    terminals,
    rows,
    fallbackOwners,
    contexts: equal ? previous : contexts
  }
  return cache
}

/** Canonical contexts stay in storage; actual rows and parent aliases are a shared read-only view. */
export function selectVisibleAgentOrchestration(state: VisibleOrchestrationState): Contexts {
  if (!state.unifiedTabsByWorktree) {
    return state.runtimeAgentOrchestrationByPaneKey ?? EMPTY
  }
  return projection(state).contexts
}

const reportingBySource = new WeakMap<Contexts, Contexts>()
/** The contexts of agents that report to a coordinator, without those kept only to nest a row. */
export function reportingAgentOrchestration(contexts: Contexts): Contexts {
  let reporting = reportingBySource.get(contexts)
  if (!reporting) {
    const entries = Object.entries(contexts)
    const kept = entries.filter(([, context]) => !isRestoredLineage(context))
    reporting = kept.length === entries.length ? contexts : Object.fromEntries(kept)
    reportingBySource.set(contexts, reporting)
  }
  return reporting
}

/** The same row identity joins graph enrichment and first status paint, without translating stored parents. */
export function canonicalOrchestrationForRow(
  state: VisibleOrchestrationState,
  paneKey: string
): AgentStatusOrchestrationContext | undefined {
  const row = rowIdentities(state).canonical.get(paneKey)
  const context = storedContext(state, row, paneKey)
  // A status row that took on restored lineage would read as a worker and mute its news.
  return context &&
    !isRestoredLineage(context) &&
    (!row || row.host === (producerByContext.get(context) ?? LOCAL_EXECUTION_HOST_ID))
    ? context
    : undefined
}
