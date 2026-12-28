import type { AppState } from '../../../types'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { orchestrationForStatusRows } from '@/runtime/agent-orchestration/remote-row-orchestration'
import {
  parseAgentStatusPaneIdentity,
  resolveAgentStatusWorktreeId,
  mergeAgentStatusOrchestration
} from '../../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { liveEntryWorktreeId } from '@/store/slices/agent-status/projection/worktree-agent-live-index-patch'
import { buildExplicitWorktreeAgentRows } from '@/store/slices/agent-status/projection/worktree-agent-rows'
import { tabFromWorktreeAttributedStatusEntry } from '@/store/slices/agent-status/projection/worktree-agent-row-fallback-tab'
import { agentEntrySessionStartedAt } from '../../../../../../shared/agent-session/lifecycle/resume/agent-session-start-time'
import {
  hasUnsettledOrchestrationDispatch,
  type AgentStatusEntry,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import { applyAgentPaneActivityFlags } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  resolveAttention,
  IDLE
} from '../../../../../../shared/sidebar-list/sorting/smart-attention'
import {
  classifyEvictionCandidate,
  classifyPaneKeyLiveness
} from '../live-status/agent-status-capacity-eviction'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { legacyStatusTitleRowKey } from '@/store/slices/agent-status/projection/legacy-status-title-row-key'
import {
  FLAGS,
  emptySummary,
  type Contribution,
  type PreparedRow
} from './agent-status-projection-types'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { ProjectionTopology } from './agent-status-projection-topology'

const EMPTY_ROWS: DashboardAgentRow[] = []

function applyOrchestrationWorkerFlags(
  flags: ReturnType<typeof emptySummary>,
  entry: Pick<AgentStatusEntry, 'state' | 'interrupted' | 'restoredUnconfirmed'>,
  orchestration: AgentStatusOrchestrationContext | undefined
): void {
  if (hasUnsettledOrchestrationDispatch(orchestration)) {
    flags.hasUnsettledWorker = true
    return
  }
  if (
    orchestration?.dispatchStatus === 'failed' ||
    orchestration?.dispatchStatus === 'circuit_broken'
  ) {
    flags.hasFailedWorker = true
    return
  }
  if (
    orchestration?.dispatchStatus === 'completed' &&
    entry.state === 'done' &&
    !entry.interrupted &&
    !entry.restoredUnconfirmed
  ) {
    flags.hasCompletedWorker = true
  }
}

export function stageProjectionRows(
  data: AgentStatusProjectionState,
  state: AppState,
  topology: ProjectionTopology
) {
  const {
    changedKeys,
    nextTabs,
    represented,
    now,
    nextFallback,
    nextFallbackTabs,
    ownerOf,
    sourceEntry
  } = topology
  // Remote hosts' contexts join by the same row identity the sidebar uses.
  const contexts = orchestrationForStatusRows(state)
  const ownerLookup = { get: ownerOf }
  const readTabFallbacks = (tabId: string) => {
    const rowKeys = nextFallbackTabs.get(tabId) ?? data.fallbackByTab.get(tabId)
    if (!rowKeys) {
      return []
    }
    const result: (DashboardAgentRow | null | undefined)[] = []
    for (const rowKey of rowKeys) {
      result.push(
        nextFallback.has(rowKey) ? nextFallback.get(rowKey) : data.fallbackRows.get(rowKey)
      )
    }
    return result
  }
  const nextSuppressions = new Map<string, readonly string[]>(),
    suppressionDeltas = new Map<string, number>()
  const delta = (key: string, sign: number) =>
    suppressionDeltas.set(key, (suppressionDeltas.get(key) ?? 0) + sign)
  for (const key of changedKeys) {
    const prevSuppressed = data.suppressionsBySource.get(key)
    if (prevSuppressed) {
      for (let i = 0; i < prevSuppressed.length; i += 1) {
        delta(prevSuppressed[i], -1)
      }
    }
    const entry = sourceEntry(key),
      keys: string[] = []
    const identity = parseAgentStatusPaneIdentity(key, represented.get(key))
    if (entry && identity) {
      keys.push(key)
      const titleRowKey = legacyStatusTitleRowKey(
        key,
        state.terminalLayoutsByTabId,
        readTabFallbacks
      )
      if (titleRowKey) {
        keys.push(titleRowKey)
      }
      const orchestration = mergeAgentStatusOrchestration(entry, contexts[key])
      const parent = orchestration?.parentPaneKey
      const parsed = parent ? parsePaneKey(parent) : null
      const owner = resolveAgentStatusWorktreeId(entry, ownerLookup, orchestration)
      if (entry.state === 'done' && parsed && owner && ownerOf(parsed.tabId) === owner) {
        keys.push(parent!)
      }
    }
    nextSuppressions.set(key, keys)
    for (let i = 0; i < keys.length; i += 1) {
      delta(keys[i], 1)
    }
  }
  for (const key of suppressionDeltas.keys()) {
    changedKeys.add(key)
  }
  const prepared = new Map<string, PreparedRow>(),
    classifier = classifyPaneKeyLiveness(state.terminalLayoutsByTabId, represented, ownerLookup)
  for (const key of changedKeys) {
    const accepted = state.agentStatusByPaneKey.get(key),
      entry = sourceEntry(key)
    const identity = parseAgentStatusPaneIdentity(key, represented.get(key)),
      tabId = identity?.tabId
    const worktreeId = entry
      ? liveEntryWorktreeId(key, entry, ownerLookup, represented)
      : tabId
        ? ownerOf(tabId)
        : undefined
    const tab = tabId
      ? nextTabs.has(tabId)
        ? nextTabs.get(tabId)
        : data.tabs.get(tabId)
      : undefined
    const fallback = nextFallback.has(key) ? nextFallback.get(key) : data.fallbackRows.get(key)
    const displayTab = entry
      ? (tab ??
        tabFromWorktreeAttributedStatusEntry(
          entry,
          agentEntrySessionStartedAt(entry),
          represented.get(key)
        ))
      : tab
    const hasLivePty = Boolean(tabId && state.ptyIdsByTabId[tabId]?.length)
    const suppressed = (data.suppressed.get(key) ?? 0) + (suppressionDeltas.get(key) ?? 0) > 0
    const rows =
      entry && displayTab && worktreeId
        ? buildExplicitWorktreeAgentRows(entry, displayTab, now, hasLivePty, contexts)
        : fallback && worktreeId && !suppressed
          ? [fallback]
          : EMPTY_ROWS
    let contribution: Contribution | undefined
    const orchestration = entry ? mergeAgentStatusOrchestration(entry, contexts[key]) : undefined
    const summaryWorktreeId = entry
      ? resolveAgentStatusWorktreeId(entry, ownerLookup, orchestration)
      : undefined
    if (entry && summaryWorktreeId && identity) {
      const flags = emptySummary(),
        panes: string[] = [],
        stale: string[] = [],
        fresh = isAgentStatusFresh(entry, now)
      if (entry.restoredUnconfirmed || fresh) {
        panes.push(`${identity.tabId}\0${identity.paneId}`)
      } else {
        stale.push(`${identity.tabId}\0${identity.paneId}`)
      }
      if (!accepted) {
        flags.hasPermission = true
      } else if (!entry.restoredUnconfirmed && fresh) {
        if (!entry.paneSleep) {
          applyAgentPaneActivityFlags(flags, entry)
        }
        const parent =
          entry.state === 'done' ? parseAgentStatusPaneIdentity(orchestration?.parentPaneKey) : null
        if (parent && ownerOf(parent.tabId) === summaryWorktreeId) {
          panes.push(`${parent.tabId}\0${parent.paneId}`)
        }
      }
      applyOrchestrationWorkerFlags(flags, entry, orchestration)
      const activeFlags: (typeof FLAGS)[number][] = []
      for (let i = 0; i < FLAGS.length; i += 1) {
        const flag = FLAGS[i]
        if (flags[flag]) {
          activeFlags.push(flag)
        }
      }
      contribution = {
        worktreeId: summaryWorktreeId,
        flags: activeFlags,
        panes,
        stale,
        attention: resolveAttention([{ kind: 'hook', entry, hasLivePty }], now),
        fresh
      }
    }
    if (!entry && rows.length && worktreeId) {
      contribution = {
        worktreeId,
        flags: [],
        panes: [],
        stale: [],
        attention: IDLE,
        titleState: rows[0].state
      }
    }
    const candidate = accepted ? classifyEvictionCandidate(accepted, classifier(key)) : null
    prepared.set(key, {
      rows,
      worktreeId,
      contribution,
      tabId,
      ...(candidate ? { candidate } : {})
    })
  }
  return { prepared, nextSuppressions, suppressionDeltas }
}
export type ProjectionRows = ReturnType<typeof stageProjectionRows>
