import {
  selectVisibleAgentOrchestration,
  type VisibleOrchestrationState
} from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { rowIdentities, type RowIdentities } from './orchestration-row-identities'

type OrchestrationIndexState = Pick<
  AppState,
  'agentStatusByPaneKey' | 'runtimeAgentOrchestrationByPaneKey' | 'tabsByWorktree'
> &
  VisibleOrchestrationState

type RuntimeOrchestrationRecord = Record<string, AgentStatusOrchestrationContext>

type RuntimeEntriesCache = {
  source: OrchestrationIndexState['runtimeAgentOrchestrationByPaneKey']
  entries: [string, AgentStatusOrchestrationContext][]
  indexByPaneKey: Map<string, number>
}

type TabMembershipCache = {
  tabsSource: OrchestrationIndexState['tabsByWorktree']
  worktreeIdsByTabId: Map<string, Set<string>>
}

type PaneWorktreeProjectionCache = {
  runtimeSource: OrchestrationIndexState['runtimeAgentOrchestrationByPaneKey']
  liveSource: OrchestrationIndexState['agentStatusByPaneKey']
  representedRows: RowIdentities | null
  paneWorktreeIds: readonly (string | undefined)[]
}

type OrchestrationIndexCache = {
  runtimeSource: OrchestrationIndexState['runtimeAgentOrchestrationByPaneKey']
  tabsSource: OrchestrationIndexState['tabsByWorktree']
  /** @see projectPaneWorktreeIds — the build's whole view of the live map. */
  paneWorktreeIds: readonly (string | undefined)[]
  recordsByWorktree: ReadonlyMap<string, RuntimeOrchestrationRecord>
}

// Partial test stores need stable empty slices for source-cache identity.
const EMPTY_SOURCE = {}

// Freeze shared empties so accidental writes cannot corrupt unrelated cards.
const EMPTY_WORKTREE_AGENT_ORCHESTRATION: RuntimeOrchestrationRecord = Object.freeze({})
const EMPTY_WORKTREE_AGENT_ORCHESTRATION_INDEX: ReadonlyMap<string, RuntimeOrchestrationRecord> =
  new Map()
const EMPTY_REPRESENTED_WORKTREES: ReadonlyMap<string, string> = new Map()

// Why null-prototype: a pane key of `__proto__` is a plain data key here. On a
// normal object the first write silently vanishes into the prototype setter,
// which both drops the entry and repoints the record's prototype.
function createRecord(): RuntimeOrchestrationRecord {
  return Object.create(null) as RuntimeOrchestrationRecord
}

let runtimeEntriesCache: RuntimeEntriesCache | null = null
let tabMembershipCache: TabMembershipCache | null = null
let paneWorktreeProjectionCache: PaneWorktreeProjectionCache | null = null
let orchestrationIndexCache: OrchestrationIndexCache | null = null

function patchPaneWorktreeIds(
  previous: readonly (string | undefined)[],
  changedPaneKeys: ReadonlySet<string>,
  indexByPaneKey: ReadonlyMap<string, number>,
  agentStatusByPaneKey: OrchestrationIndexState['agentStatusByPaneKey']
): readonly (string | undefined)[] {
  if (changedPaneKeys.size === 0) {
    return previous
  }
  let next: (string | undefined)[] | null = null
  for (const paneKey of changedPaneKeys) {
    const entryIndex = indexByPaneKey.get(paneKey)
    if (entryIndex === undefined) {
      continue
    }
    const slot = entryIndex * 3
    const nextWorktreeId = agentStatusByPaneKey.get(paneKey)?.worktreeId
    if ((next ?? previous)[slot] !== nextWorktreeId) {
      next ??= previous.slice()
      next[slot] = nextWorktreeId
    }
  }
  return next ?? previous
}

function reusePaneWorktreeIds(
  cached: PaneWorktreeProjectionCache | null,
  runtimeSource: OrchestrationIndexState['runtimeAgentOrchestrationByPaneKey'],
  representedRows: RowIdentities | null,
  indexByPaneKey: ReadonlyMap<string, number>,
  agentStatusByPaneKey: OrchestrationIndexState['agentStatusByPaneKey']
): readonly (string | undefined)[] | null {
  if (
    !cached ||
    cached.runtimeSource !== runtimeSource ||
    cached.representedRows !== representedRows
  ) {
    return null
  }
  if (
    agentStatusByPaneKey instanceof AcceptedAgentStatuses &&
    cached.liveSource instanceof AcceptedAgentStatuses
  ) {
    const changedPaneKeys = agentStatusByPaneKey.worktreeAttributionChangesSince(cached.liveSource)
    if (changedPaneKeys === null) {
      return null
    }
    const paneWorktreeIds = patchPaneWorktreeIds(
      cached.paneWorktreeIds,
      changedPaneKeys,
      indexByPaneKey,
      agentStatusByPaneKey
    )
    cached.liveSource = agentStatusByPaneKey
    cached.paneWorktreeIds = paneWorktreeIds
    return paneWorktreeIds
  }
  return cached.liveSource === agentStatusByPaneKey ? cached.paneWorktreeIds : null
}

/** Key on live attribution for exact runtime pane keys, preserving early SSH rows and ignoring stale entry.paneKey fields. */
function projectPaneWorktreeIds(
  runtimeSource: OrchestrationIndexState['runtimeAgentOrchestrationByPaneKey'],
  runtimeEntries: readonly [string, AgentStatusOrchestrationContext][],
  indexByPaneKey: ReadonlyMap<string, number>,
  agentStatusByPaneKey: OrchestrationIndexState['agentStatusByPaneKey'],
  state: OrchestrationIndexState
): readonly (string | undefined)[] {
  // Key on the RowIdentities wrapper (not its mutated worktrees Map) plus worktreeId journal deltas.
  const representedRows = state.unifiedTabsByWorktree ? rowIdentities(state) : null
  const reused = reusePaneWorktreeIds(
    paneWorktreeProjectionCache,
    runtimeSource,
    representedRows,
    indexByPaneKey,
    agentStatusByPaneKey
  )
  if (reused) {
    return reused
  }
  const paneWorktreeIds: (string | undefined)[] = []
  const represented = representedRows?.worktrees ?? EMPTY_REPRESENTED_WORKTREES
  for (const [paneKey, context] of runtimeEntries) {
    paneWorktreeIds.push(
      agentStatusByPaneKey.get(paneKey)?.worktreeId,
      represented.get(paneKey),
      represented.size > 0 && context.parentPaneKey
        ? represented.get(context.parentPaneKey)
        : undefined
    )
  }
  paneWorktreeProjectionCache = {
    runtimeSource,
    liveSource: agentStatusByPaneKey,
    representedRows,
    paneWorktreeIds
  }
  return paneWorktreeIds
}

function hasSameOrderedValues(
  previous: readonly (string | undefined)[],
  next: readonly (string | undefined)[]
): boolean {
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) {
      return false
    }
  }
  return true
}

function reuseRecordIfOrderedEqual(
  previous: RuntimeOrchestrationRecord | undefined,
  next: RuntimeOrchestrationRecord
): RuntimeOrchestrationRecord {
  if (!previous) {
    return next
  }
  const previousEntries = Object.entries(previous)
  const nextEntries = Object.entries(next)
  if (previousEntries.length !== nextEntries.length) {
    return next
  }
  for (let index = 0; index < nextEntries.length; index += 1) {
    if (
      previousEntries[index]?.[0] !== nextEntries[index]?.[0] ||
      previousEntries[index]?.[1] !== nextEntries[index]?.[1]
    ) {
      return next
    }
  }
  return previous
}

function getWorktreeIdsByTabId(
  tabsByWorktree: OrchestrationIndexState['tabsByWorktree']
): Map<string, Set<string>> {
  if (tabMembershipCache?.tabsSource === tabsByWorktree) {
    return tabMembershipCache.worktreeIdsByTabId
  }
  // A tab ID can belong to several worktrees; attribute its panes to each.
  const worktreeIdsByTabId = new Map<string, Set<string>>()
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    for (const tab of tabs ?? []) {
      const tabId = tab.id
      const existing = worktreeIdsByTabId.get(tabId)
      if (existing) {
        existing.add(worktreeId)
      } else {
        worktreeIdsByTabId.set(tabId, new Set([worktreeId]))
      }
    }
  }
  tabMembershipCache = { tabsSource: tabsByWorktree, worktreeIdsByTabId }
  return worktreeIdsByTabId
}

function buildIndex(
  runtimeEntries: [string, AgentStatusOrchestrationContext][],
  tabsByWorktree: OrchestrationIndexState['tabsByWorktree'],
  paneWorktreeIds: readonly (string | undefined)[]
): ReadonlyMap<string, RuntimeOrchestrationRecord> {
  const worktreeIdsByTabId = getWorktreeIdsByTabId(tabsByWorktree)
  const recordsByWorktree = new Map<string, RuntimeOrchestrationRecord>()

  let projectionCursor = 0
  for (const [paneKey, orchestration] of runtimeEntries) {
    const parsed = parsePaneKey(paneKey)
    const parsedParent = orchestration.parentPaneKey
      ? parsePaneKey(orchestration.parentPaneKey)
      : null
    const targets = new Set<string>()
    if (parsed) {
      for (const worktreeId of worktreeIdsByTabId.get(parsed.tabId) ?? []) {
        targets.add(worktreeId)
      }
    }
    // Keep parent links reachable before child tabs hydrate or after their live status disappears.
    if (parsedParent) {
      for (const worktreeId of worktreeIdsByTabId.get(parsedParent.tabId) ?? []) {
        targets.add(worktreeId)
      }
    }
    const liveWorktreeId = paneWorktreeIds[projectionCursor]
    const representedWorktreeId = paneWorktreeIds[projectionCursor + 1]
    const parentWorktreeId = paneWorktreeIds[projectionCursor + 2]
    if (representedWorktreeId) {
      targets.add(representedWorktreeId)
    }
    if (parentWorktreeId) {
      targets.add(parentWorktreeId)
    }
    projectionCursor += 3
    if (typeof liveWorktreeId === 'string') {
      targets.add(liveWorktreeId)
    }

    for (const worktreeId of targets) {
      let record = recordsByWorktree.get(worktreeId)
      if (!record) {
        record = createRecord()
        recordsByWorktree.set(worktreeId, record)
      }
      record[paneKey] = orchestration
    }
  }

  const previousRecords = orchestrationIndexCache?.recordsByWorktree
  for (const [worktreeId, record] of recordsByWorktree) {
    recordsByWorktree.set(
      worktreeId,
      reuseRecordIfOrderedEqual(previousRecords?.get(worktreeId), record)
    )
  }
  return recordsByWorktree
}

/** Share one worktree index, rebuilding only for context, tab or per-pane attribution changes; unrelated status pings are free. */
export function selectWorktreeAgentOrchestrationIndex(
  state: OrchestrationIndexState
): ReadonlyMap<string, RuntimeOrchestrationRecord> {
  const runtimeAgentOrchestrationByPaneKey = selectVisibleAgentOrchestration(state)
  // Cache context entries separately so unrelated live churn cannot force enumeration.
  if (runtimeEntriesCache?.source !== runtimeAgentOrchestrationByPaneKey) {
    const entries = Object.entries(runtimeAgentOrchestrationByPaneKey)
    const indexByPaneKey = new Map<string, number>()
    let index = 0
    for (const [paneKey] of entries) {
      indexByPaneKey.set(paneKey, index)
      index += 1
    }
    runtimeEntriesCache = { source: runtimeAgentOrchestrationByPaneKey, entries, indexByPaneKey }
  }
  const runtimeEntries = runtimeEntriesCache.entries
  // With no contexts, leave unrelated slices unread.
  if (runtimeEntries.length === 0) {
    // Keep empty entries cached to avoid re-enumerating once per card.
    tabMembershipCache = null
    paneWorktreeProjectionCache = null
    orchestrationIndexCache = null
    return EMPTY_WORKTREE_AGENT_ORCHESTRATION_INDEX
  }

  const tabsByWorktree = state.tabsByWorktree ?? EMPTY_SOURCE
  const paneWorktreeIds = projectPaneWorktreeIds(
    runtimeAgentOrchestrationByPaneKey,
    runtimeEntries,
    runtimeEntriesCache.indexByPaneKey,
    state.agentStatusByPaneKey ?? EMPTY_SOURCE,
    state
  )
  if (
    orchestrationIndexCache?.runtimeSource === runtimeAgentOrchestrationByPaneKey &&
    orchestrationIndexCache.tabsSource === tabsByWorktree &&
    hasSameOrderedValues(orchestrationIndexCache.paneWorktreeIds, paneWorktreeIds)
  ) {
    // Adopt the equal projection so later cards compare by identity without walking it.
    orchestrationIndexCache.paneWorktreeIds = paneWorktreeIds
    return orchestrationIndexCache.recordsByWorktree
  }

  // buildIndex reuses the previous build's records, so publish the new cache only after it runs.
  const recordsByWorktree = buildIndex(runtimeEntries, tabsByWorktree, paneWorktreeIds)
  orchestrationIndexCache = {
    runtimeSource: runtimeAgentOrchestrationByPaneKey,
    tabsSource: tabsByWorktree,
    paneWorktreeIds,
    recordsByWorktree
  }
  return recordsByWorktree
}

export function selectWorktreeAgentOrchestration(
  state: OrchestrationIndexState,
  worktreeId: string
): RuntimeOrchestrationRecord {
  return (
    selectWorktreeAgentOrchestrationIndex(state).get(worktreeId) ??
    EMPTY_WORKTREE_AGENT_ORCHESTRATION
  )
}
