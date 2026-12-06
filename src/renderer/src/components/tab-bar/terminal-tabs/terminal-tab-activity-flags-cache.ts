import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  isAgentStatusFresh,
  AGENT_STATUS_STALE_AFTER_MS
} from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { resolveProgramStatusPresentation } from '../../../../../shared/program-status/presentation'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  type WorktreeStatus,
  applyAgentPaneActivityFlags,
  type AgentPaneActivityFlags
} from '../../../../../shared/worktree/row-display/worktree-status-rollup'

type ProgressRingStatus = Extract<WorktreeStatus, 'working' | 'permission'>
type PaneProgramProgress = { progress: number; updatedAt: number }

export type TerminalTabActivityFlags = AgentPaneActivityFlags & {
  paneIds: Set<string>
  /** Panes whose row went stale; suppress generated permission labels only. */
  stalePaneIds: Set<string>
  /** Newest program progress per status it would drive, so ring tone and percent share a pane. */
  programProgress: Partial<Record<ProgressRingStatus, PaneProgramProgress>>
}

type FlagsCache = {
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | undefined
  agentStatusEpoch: number | undefined
  projectionCursor: number | undefined
  flagsByTabId: Map<string, TerminalTabActivityFlags>
  paneTabByKey: Map<string, string>
  keysByTabId: Map<string, Set<string>>
}

// Index each pane-status snapshot once so per-tab Zustand selectors cost O(changed panes), not O(agents × tabs).
let flagsCache: FlagsCache | null = null

function createTerminalTabActivityFlags(): TerminalTabActivityFlags {
  return {
    hasPermission: false,
    hasLiveWorking: false,
    hasLiveMonitoring: false,
    hasFailed: false,
    hasInterrupted: false,
    hasUnconfirmed: false,
    hasLiveDone: false,
    paneIds: new Set(),
    stalePaneIds: new Set(),
    programProgress: {}
  }
}

// Mirrors applyAgentPaneActivityFlags: monitoring and verdict-marked rows drive no ring status.
function progressRingStatusForEntry(entry: AgentStatusEntry): ProgressRingStatus | null {
  if (entry.state === 'blocked' || entry.state === 'waiting') {
    return 'permission'
  }
  return entry.state === 'working' &&
    entry.workingMode !== 'monitoring' &&
    agentVerdictDisplayMark(entry) === null
    ? 'working'
    : null
}

function recordPaneProgramProgress(flags: TerminalTabActivityFlags, entry: AgentStatusEntry): void {
  const progress = resolveProgramStatusPresentation(entry).progress
  const status = progress === undefined ? null : progressRingStatusForEntry(entry)
  if (progress === undefined || status === null) {
    return
  }
  // A split tab with several reporting panes shows the most recently updated one.
  const current = flags.programProgress[status]
  if (!current || current.updatedAt < entry.updatedAt) {
    flags.programProgress[status] = { progress, updatedAt: entry.updatedAt }
  }
}

// Preserve legacy numeric pane IDs so title-evidence deduplication matches restored/imported sessions.
function parseAgentStatusPaneKey(paneKey: string): { tabId: string; paneId: string } | null {
  const parsed = parsePaneKey(paneKey)
  if (parsed) {
    return { tabId: parsed.tabId, paneId: parsed.leafId }
  }
  const legacy = parseLegacyNumericPaneKey(paneKey)
  return legacy ? { tabId: legacy.tabId, paneId: legacy.numericPaneId } : null
}

function applyEntryToTabActivityFlags(
  flags: TerminalTabActivityFlags,
  paneId: string,
  entry: AgentStatusEntry,
  now: number
): void {
  if (entry.restoredUnconfirmed) {
    flags.paneIds.add(paneId)
    return
  }
  // Apply sidebar freshness rules so abandoned/slept panes cannot keep tab spinners alive.
  if (!isAgentStatusFresh(entry, now, AGENT_STATUS_STALE_AFTER_MS)) {
    // Stale identity suppresses Orca's one-shot permission label without suppressing native titles.
    flags.stalePaneIds.add(paneId)
    return
  }
  flags.paneIds.add(paneId)
  applyAgentPaneActivityFlags(flags, entry)
  recordPaneProgramProgress(flags, entry)
}

function updateCachedTerminalTabActivityFlags(
  cache: FlagsCache,
  statuses: AcceptedAgentStatuses,
  changed: ReadonlySet<string>
): Map<string, TerminalTabActivityFlags> {
  const dirtyTabs = new Set<string>()
  for (const paneKey of changed) {
    const previousTabId = cache.paneTabByKey.get(paneKey)
    const entry = statuses.get(paneKey)
    const nextTabId = entry ? parseAgentStatusPaneKey(entry.paneKey || paneKey)?.tabId : undefined
    if (previousTabId && previousTabId !== nextTabId) {
      dirtyTabs.add(previousTabId)
      const previousKeys = cache.keysByTabId.get(previousTabId)
      previousKeys?.delete(paneKey)
      if (previousKeys?.size === 0) {
        cache.keysByTabId.delete(previousTabId)
      }
    }
    if (nextTabId) {
      dirtyTabs.add(nextTabId)
      cache.paneTabByKey.set(paneKey, nextTabId)
      let tabKeys = cache.keysByTabId.get(nextTabId)
      if (!tabKeys) {
        tabKeys = new Set()
        cache.keysByTabId.set(nextTabId, tabKeys)
      }
      tabKeys.add(paneKey)
    } else {
      cache.paneTabByKey.delete(paneKey)
    }
  }
  if (dirtyTabs.size > 0) {
    const now = Date.now()
    for (const tabId of dirtyTabs) {
      const tabKeys = cache.keysByTabId.get(tabId)
      if (!tabKeys || tabKeys.size === 0) {
        cache.flagsByTabId.delete(tabId)
        continue
      }
      const flags = createTerminalTabActivityFlags()
      let populated = false
      for (const paneKey of tabKeys) {
        const entry = statuses.get(paneKey)
        const identity = entry ? parseAgentStatusPaneKey(entry.paneKey || paneKey) : null
        if (!entry || !identity || identity.tabId !== tabId) {
          continue
        }
        populated = true
        applyEntryToTabActivityFlags(flags, identity.paneId, entry, now)
      }
      if (populated) {
        cache.flagsByTabId.set(tabId, flags)
      } else {
        cache.flagsByTabId.delete(tabId)
      }
    }
  }
  cache.agentStatusByPaneKey = statuses
  cache.projectionCursor = statuses.projection.changeCursor()
  return cache.flagsByTabId
}

export function getTerminalTabActivityFlags(
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | undefined,
  agentStatusEpoch: number | undefined
): Map<string, TerminalTabActivityFlags> {
  // Invalidate on freshness epoch as well as map identity; stale boundaries advance without replacing hook rows.
  if (
    flagsCache &&
    flagsCache.agentStatusByPaneKey === agentStatusByPaneKey &&
    flagsCache.agentStatusEpoch === agentStatusEpoch
  ) {
    return flagsCache.flagsByTabId
  }

  if (
    flagsCache &&
    flagsCache.agentStatusEpoch === agentStatusEpoch &&
    flagsCache.projectionCursor !== undefined &&
    agentStatusByPaneKey instanceof AcceptedAgentStatuses &&
    flagsCache.agentStatusByPaneKey instanceof AcceptedAgentStatuses &&
    agentStatusByPaneKey.sharesOwner(flagsCache.agentStatusByPaneKey) &&
    agentStatusByPaneKey.replacementCount === 0
  ) {
    const nextCursor = agentStatusByPaneKey.projection.changeCursor()
    const changed =
      nextCursor > flagsCache.projectionCursor
        ? agentStatusByPaneKey.projection.changesSince(flagsCache.projectionCursor)
        : null
    if (changed !== null) {
      return updateCachedTerminalTabActivityFlags(flagsCache, agentStatusByPaneKey, changed)
    }
  }

  const flagsByTabId = new Map<string, TerminalTabActivityFlags>()
  const paneTabByKey = new Map<string, string>()
  const keysByTabId = new Map<string, Set<string>>()
  const projectionCursor =
    agentStatusByPaneKey instanceof AcceptedAgentStatuses &&
    agentStatusByPaneKey.replacementCount === 0
      ? agentStatusByPaneKey.projection.changeCursor()
      : undefined
  if (!agentStatusByPaneKey) {
    flagsCache = {
      agentStatusByPaneKey,
      agentStatusEpoch,
      projectionCursor,
      flagsByTabId,
      paneTabByKey,
      keysByTabId
    }
    return flagsByTabId
  }
  const now = Date.now()
  for (const [paneKey, entry] of agentStatusByPaneKey.entries()) {
    const identity = parseAgentStatusPaneKey(entry.paneKey || paneKey)
    if (!identity) {
      continue
    }
    paneTabByKey.set(paneKey, identity.tabId)
    let tabKeys = keysByTabId.get(identity.tabId)
    if (!tabKeys) {
      tabKeys = new Set()
      keysByTabId.set(identity.tabId, tabKeys)
    }
    tabKeys.add(paneKey)
    let flags = flagsByTabId.get(identity.tabId)
    if (!flags) {
      flags = createTerminalTabActivityFlags()
      flagsByTabId.set(identity.tabId, flags)
    }
    applyEntryToTabActivityFlags(flags, identity.paneId, entry, now)
  }

  flagsCache = {
    agentStatusByPaneKey,
    agentStatusEpoch,
    projectionCursor,
    flagsByTabId,
    paneTabByKey,
    keysByTabId
  }
  return flagsByTabId
}
