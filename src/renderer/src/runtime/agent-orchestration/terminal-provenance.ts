import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import {
  addMergedHost,
  anySavedValueMoved,
  applyBucketDelta,
  createMergedHostMap,
  EMPTY,
  extractTerminalTabContributions,
  extractUnifiedContributions,
  hostMapsEqual,
  resolveTabPtyHost,
  type HostContribution,
  type NormalizedTerminalInputs,
  type SavedEntry,
  type TerminalInputs,
  type TerminalLedger
} from './terminal-provenance-ledger'

export type { TerminalInputs } from './terminal-provenance-ledger'

let visits = 0
const countVisit = () => {
  visits++
}
export function terminalProvenanceVisits(): number {
  return visits
}

let terminalLedger: TerminalLedger | undefined
let terminalCache:
  | {
      inputs: NormalizedTerminalInputs
      hosts: Map<string, string | null>
      ptys: Map<string, string | null>
      /** A terminal tab's host by bare tab id, which is how a pane key names it. */
      tabs: Map<string, string | null>
    }
  | undefined

function buildPtysMap(
  ptyIdsByTabId: NormalizedTerminalInputs['ptyIds'],
  onVisit?: () => void
): Map<string, string | null> {
  const ptys = new Map<string, string | null>()
  for (const [tab, ids] of Object.entries(ptyIdsByTabId)) {
    const host = resolveTabPtyHost(ids, onVisit)
    if (host !== undefined) {
      ptys.set(tab, host)
    }
  }
  return ptys
}

function buildHostLedger(
  unifiedTabsByWorktree: NormalizedTerminalInputs['unifiedTabs'],
  tabsByWorktree: NormalizedTerminalInputs['terminalTabs'],
  onVisit?: () => void
): Pick<TerminalLedger, 'hosts' | 'tabs' | 'unifiedByBucket' | 'tabsByBucket'> {
  const hosts = createMergedHostMap()
  const tabs = createMergedHostMap()
  const unifiedByBucket = new Map<string, readonly HostContribution[]>()
  const tabsByBucket = new Map<string, readonly HostContribution[]>()
  for (const [bucketKey, rows] of Object.entries(unifiedTabsByWorktree)) {
    const contributions = extractUnifiedContributions(rows, onVisit)
    if (contributions.length > 0) {
      unifiedByBucket.set(bucketKey, contributions)
      for (const entry of contributions) {
        addMergedHost(hosts, entry.hostKey, entry.host)
        addMergedHost(tabs, entry.tabId, entry.host)
      }
    }
  }
  for (const [worktree, rows] of Object.entries(tabsByWorktree)) {
    const contributions = extractTerminalTabContributions(worktree, rows, onVisit)
    if (contributions.length > 0) {
      tabsByBucket.set(worktree, contributions)
      for (const entry of contributions) {
        addMergedHost(hosts, entry.hostKey, entry.host)
        addMergedHost(tabs, entry.tabId, entry.host)
      }
    }
  }
  return { hosts, tabs, unifiedByBucket, tabsByBucket }
}

/** Full recompute without touching cache or visit counters; for parity tests. */
export function computeTerminalProvenanceFullForTest(state: TerminalInputs): {
  hosts: Map<string, string | null>
  ptys: Map<string, string | null>
  tabs: Map<string, string | null>
} {
  const ptys = buildPtysMap(state.ptyIdsByTabId ?? EMPTY)
  const { hosts, tabs } = buildHostLedger(
    state.unifiedTabsByWorktree ?? EMPTY,
    state.tabsByWorktree ?? EMPTY
  )
  return { hosts: hosts.values, ptys, tabs: tabs.values }
}

/** Which host runs each terminal tab, from its recorded host and its PTY ids. */
export function terminalProvenance(state: TerminalInputs) {
  const inputs: NormalizedTerminalInputs = {
    unifiedTabs: state.unifiedTabsByWorktree ?? EMPTY,
    terminalTabs: state.tabsByWorktree ?? EMPTY,
    ptyIds: state.ptyIdsByTabId ?? EMPTY
  }
  if (
    terminalCache &&
    terminalLedger &&
    terminalLedger.inputs.ptyIds === inputs.ptyIds &&
    terminalLedger.inputs.unifiedTabs === inputs.unifiedTabs &&
    terminalLedger.inputs.terminalTabs === inputs.terminalTabs
  ) {
    return terminalCache
  }
  if (!terminalLedger || !terminalCache) {
    const ptys = buildPtysMap(inputs.ptyIds, countVisit)
    const hostLedger = buildHostLedger(inputs.unifiedTabs, inputs.terminalTabs, countVisit)
    terminalLedger = { inputs, ptys, ...hostLedger }
    terminalCache = {
      inputs,
      hosts: terminalLedger.hosts.values,
      ptys: terminalLedger.ptys,
      tabs: terminalLedger.tabs.values
    }
    return terminalCache
  }

  let changed = false

  if (inputs.ptyIds !== terminalLedger.inputs.ptyIds) {
    const ptyChanges = readRecordChanges(inputs.ptyIds, terminalLedger.inputs.ptyIds)
    if (ptyChanges?.kind === 'addressed') {
      for (const tab of ptyChanges.keys) {
        const nextHost = Object.hasOwn(inputs.ptyIds, tab)
          ? resolveTabPtyHost(inputs.ptyIds[tab], countVisit)
          : undefined
        const hadPrev = terminalLedger.ptys.has(tab)
        const prevHost = terminalLedger.ptys.get(tab)
        if (nextHost === undefined) {
          if (hadPrev) {
            terminalLedger.ptys.delete(tab)
            changed = true
          }
        } else if (!hadPrev || prevHost !== nextHost) {
          terminalLedger.ptys.set(tab, nextHost)
          changed = true
        }
      }
    } else if (ptyChanges) {
      const rebuiltPtys = buildPtysMap(inputs.ptyIds, countVisit)
      if (!hostMapsEqual(terminalLedger.ptys, rebuiltPtys)) {
        terminalLedger.ptys = rebuiltPtys
        changed = true
      }
    }
  }

  const unifiedChanged = inputs.unifiedTabs !== terminalLedger.inputs.unifiedTabs
  const tabsChanged = inputs.terminalTabs !== terminalLedger.inputs.terminalTabs
  if (unifiedChanged || tabsChanged) {
    const unifiedChanges = unifiedChanged
      ? readRecordChanges(inputs.unifiedTabs, terminalLedger.inputs.unifiedTabs)
      : null
    const tabsChanges = tabsChanged
      ? readRecordChanges(inputs.terminalTabs, terminalLedger.inputs.terminalTabs)
      : null
    const canIncrement =
      (!unifiedChanges || unifiedChanges.kind === 'addressed') &&
      (!tabsChanges || tabsChanges.kind === 'addressed')
    if (canIncrement) {
      const beforeHosts = new Map<string, SavedEntry>()
      const beforeTabs = new Map<string, SavedEntry>()
      if (unifiedChanges?.kind === 'addressed') {
        applyBucketDelta(
          terminalLedger,
          terminalLedger.unifiedByBucket,
          unifiedChanges.keys,
          (bucketKey) =>
            extractUnifiedContributions(
              Object.hasOwn(inputs.unifiedTabs, bucketKey)
                ? inputs.unifiedTabs[bucketKey]
                : undefined,
              countVisit
            ),
          beforeHosts,
          beforeTabs
        )
      }
      if (tabsChanges?.kind === 'addressed') {
        applyBucketDelta(
          terminalLedger,
          terminalLedger.tabsByBucket,
          tabsChanges.keys,
          (worktree) =>
            extractTerminalTabContributions(
              worktree,
              Object.hasOwn(inputs.terminalTabs, worktree)
                ? inputs.terminalTabs[worktree]
                : undefined,
              countVisit
            ),
          beforeHosts,
          beforeTabs
        )
      }
      if (
        anySavedValueMoved(beforeHosts, terminalLedger.hosts.values) ||
        anySavedValueMoved(beforeTabs, terminalLedger.tabs.values)
      ) {
        changed = true
      }
    } else {
      const rebuilt = buildHostLedger(inputs.unifiedTabs, inputs.terminalTabs, countVisit)
      if (
        !hostMapsEqual(terminalLedger.hosts.values, rebuilt.hosts.values) ||
        !hostMapsEqual(terminalLedger.tabs.values, rebuilt.tabs.values)
      ) {
        changed = true
      }
      terminalLedger.hosts = rebuilt.hosts
      terminalLedger.tabs = rebuilt.tabs
      terminalLedger.unifiedByBucket = rebuilt.unifiedByBucket
      terminalLedger.tabsByBucket = rebuilt.tabsByBucket
    }
  }

  terminalLedger.inputs = inputs
  if (!changed) {
    // Returning the same object keeps downstream orchestration projections cached in O(1).
    terminalCache.inputs = inputs
    terminalCache.hosts = terminalLedger.hosts.values
    terminalCache.ptys = terminalLedger.ptys
    terminalCache.tabs = terminalLedger.tabs.values
    return terminalCache
  }
  terminalCache = {
    inputs,
    hosts: terminalLedger.hosts.values,
    ptys: terminalLedger.ptys,
    tabs: terminalLedger.tabs.values
  }
  return terminalCache
}
