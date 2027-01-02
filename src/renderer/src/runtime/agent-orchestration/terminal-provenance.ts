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

/** Brings each terminal's PTY host up to date; true when one moved. */
function refreshPtyHosts(
  ledger: TerminalLedger,
  ptyIds: NormalizedTerminalInputs['ptyIds']
): boolean {
  if (ptyIds === ledger.inputs.ptyIds) {
    return false
  }
  let changed = false
  const ptyChanges = readRecordChanges(ptyIds, ledger.inputs.ptyIds)
  if (ptyChanges?.kind === 'addressed') {
    for (const tab of ptyChanges.keys) {
      const nextHost = Object.hasOwn(ptyIds, tab)
        ? resolveTabPtyHost(ptyIds[tab], countVisit)
        : undefined
      const hadPrev = ledger.ptys.has(tab)
      const prevHost = ledger.ptys.get(tab)
      if (nextHost === undefined) {
        if (hadPrev) {
          ledger.ptys.delete(tab)
          changed = true
        }
      } else if (!hadPrev || prevHost !== nextHost) {
        ledger.ptys.set(tab, nextHost)
        changed = true
      }
    }
  } else if (ptyChanges) {
    const rebuiltPtys = buildPtysMap(ptyIds, countVisit)
    if (!hostMapsEqual(ledger.ptys, rebuiltPtys)) {
      ledger.ptys = rebuiltPtys
      changed = true
    }
  }
  return changed
}

/** Brings the hosts recorded on tab rows up to date; true when one moved. */
function refreshTabHosts(ledger: TerminalLedger, inputs: NormalizedTerminalInputs): boolean {
  const unifiedChanged = inputs.unifiedTabs !== ledger.inputs.unifiedTabs
  const tabsChanged = inputs.terminalTabs !== ledger.inputs.terminalTabs
  if (!unifiedChanged && !tabsChanged) {
    return false
  }
  const unifiedChanges = unifiedChanged
    ? readRecordChanges(inputs.unifiedTabs, ledger.inputs.unifiedTabs)
    : null
  const tabsChanges = tabsChanged
    ? readRecordChanges(inputs.terminalTabs, ledger.inputs.terminalTabs)
    : null
  if (unifiedChanges?.kind === 'full-resync' || tabsChanges?.kind === 'full-resync') {
    return rebuildTabHosts(ledger, inputs)
  }
  const beforeHosts = new Map<string, SavedEntry>()
  const beforeTabs = new Map<string, SavedEntry>()
  if (unifiedChanges?.kind === 'addressed') {
    applyBucketDelta(
      ledger,
      ledger.unifiedByBucket,
      unifiedChanges.keys,
      (bucketKey) =>
        extractUnifiedContributions(
          Object.hasOwn(inputs.unifiedTabs, bucketKey) ? inputs.unifiedTabs[bucketKey] : undefined,
          countVisit
        ),
      beforeHosts,
      beforeTabs
    )
  }
  if (tabsChanges?.kind === 'addressed') {
    applyBucketDelta(
      ledger,
      ledger.tabsByBucket,
      tabsChanges.keys,
      (worktree) =>
        extractTerminalTabContributions(
          worktree,
          Object.hasOwn(inputs.terminalTabs, worktree) ? inputs.terminalTabs[worktree] : undefined,
          countVisit
        ),
      beforeHosts,
      beforeTabs
    )
  }
  return (
    anySavedValueMoved(beforeHosts, ledger.hosts.values) ||
    anySavedValueMoved(beforeTabs, ledger.tabs.values)
  )
}

function rebuildTabHosts(ledger: TerminalLedger, inputs: NormalizedTerminalInputs): boolean {
  const rebuilt = buildHostLedger(inputs.unifiedTabs, inputs.terminalTabs, countVisit)
  const changed =
    !hostMapsEqual(ledger.hosts.values, rebuilt.hosts.values) ||
    !hostMapsEqual(ledger.tabs.values, rebuilt.tabs.values)
  Object.assign(ledger, rebuilt)
  return changed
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

  const ptysMoved = refreshPtyHosts(terminalLedger, inputs.ptyIds)
  const tabHostsMoved = refreshTabHosts(terminalLedger, inputs)

  terminalLedger.inputs = inputs
  if (!ptysMoved && !tabHostsMoved) {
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
