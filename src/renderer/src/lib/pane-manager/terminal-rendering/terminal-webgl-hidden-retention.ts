import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  disposeEntryContexts,
  hasAnyProtectedSyncPane,
  liveContextCount,
  stripAnyPanesFromEntry,
  stripOrdinaryPanesFromEntry,
  type HiddenWebglRetentionOwner,
  type RetainedHiddenEntry
} from './terminal-webgl-hidden-retention-ops'
import {
  createSyncFramePredicate,
  isPaneHoldingSynchronizedFrame,
  type SyncFramePredicate
} from './terminal-webgl-sync-frame-scan'

export {
  createSyncFramePredicate,
  isPaneHoldingSynchronizedFrame,
  type HiddenWebglRetentionOwner,
  type SyncFramePredicate
}

// Hidden panes drop their ~15 MiB drawing buffers after 30s (#52650), leaving ~3.5 MiB/context
// and +0 MiB Metal graphics on macOS; Mesa/ANGLE retain ~8-15 MiB driver heap per live context,
// so keep the lower budget on full worktree hides.
const MAX_RETAINED_HIDDEN_WEBGL_CONTEXTS_MACOS = 12
const MAX_RETAINED_HIDDEN_WEBGL_CONTEXTS_NON_MACOS = 4
// Match TERMINAL_TAB_HOT_RETAIN_LIMIT for single-pane tabs. Each split still costs one slot.
const MAX_RETAINED_DESKTOP_TAB_CONTEXTS = 6

export function maxRetainedHiddenWebglContexts(mode: 'full' | 'tab'): number {
  if (typeof navigator !== 'undefined') {
    const { userAgent, maxTouchPoints } = navigator
    if (userAgent.includes('Macintosh') && !(maxTouchPoints > 0)) {
      return MAX_RETAINED_HIDDEN_WEBGL_CONTEXTS_MACOS
    }
    if (mode === 'tab' && /Windows|Linux/.test(userAgent) && !userAgent.includes('Android')) {
      return MAX_RETAINED_DESKTOP_TAB_CONTEXTS
    }
  }
  return MAX_RETAINED_HIDDEN_WEBGL_CONTEXTS_NON_MACOS
}

// LRU: oldest suspend first.
const retainedEntries: RetainedHiddenEntry[] = []

function findOldestNonSyncEntryIndex(
  skipOwner: HiddenWebglRetentionOwner | undefined,
  isSync: SyncFramePredicate
): number {
  let oldestRegular = -1
  for (let i = 0; i < retainedEntries.length; i++) {
    const entry = retainedEntries[i]
    if (entry.owner === skipOwner || hasAnyProtectedSyncPane(entry, isSync)) {
      continue
    }
    if (entry.speculative) {
      return i
    }
    if (oldestRegular === -1) {
      oldestRegular = i
    }
  }
  return oldestRegular
}

function removeEntry(owner: HiddenWebglRetentionOwner): void {
  const index = retainedEntries.findIndex((entry) => entry.owner === owner)
  if (index !== -1) {
    retainedEntries.splice(index, 1)
  }
}

function rejectOwner(existingIndex: number): false {
  if (existingIndex !== -1) {
    retainedEntries.splice(existingIndex, 1)
  }
  return false
}

function upsertEntry(
  entry: RetainedHiddenEntry,
  existingIndex: number,
  preservePosition: boolean
): void {
  if (preservePosition) {
    retainedEntries[existingIndex] = entry
    return
  }
  if (existingIndex !== -1) {
    retainedEntries.splice(existingIndex, 1)
  }
  retainedEntries.push(entry)
}

function capIncomingOrdinaryForExistingSync(
  entry: RetainedHiddenEntry,
  owner: HiddenWebglRetentionOwner,
  otherTotal: number,
  ownCount: number,
  maxContexts: number,
  isSync: SyncFramePredicate
): number {
  const overflow = otherTotal + ownCount - maxContexts
  let evictableOrdinary = 0
  let protectedSyncCount = 0
  let needsExactSyncCount = false
  for (const other of retainedEntries) {
    if (other.owner === owner) {
      continue
    }
    for (const pane of other.livePanes()) {
      if (!pane.webglAddon) {
        continue
      }
      if (isSync(pane)) {
        protectedSyncCount += 1
        if (protectedSyncCount + ownCount > maxContexts) {
          needsExactSyncCount = true
        }
      } else {
        evictableOrdinary += 1
        if (!needsExactSyncCount && evictableOrdinary >= overflow) {
          return ownCount
        }
      }
    }
  }
  if (!needsExactSyncCount) {
    return ownCount
  }
  let ownSyncCount = 0
  for (const pane of entry.livePanes()) {
    if (pane.webglAddon && isSync(pane)) {
      ownSyncCount += 1
    }
  }
  const maxAllowedOwnOrdinary = Math.max(0, maxContexts - protectedSyncCount - ownSyncCount)
  const ownOrdinaryCount = ownCount - ownSyncCount
  if (ownSyncCount === 0 && maxAllowedOwnOrdinary === 0) {
    return 0
  }
  if (ownOrdinaryCount > maxAllowedOwnOrdinary) {
    stripOrdinaryPanesFromEntry(entry, ownOrdinaryCount - maxAllowedOwnOrdinary, isSync)
    return liveContextCount(entry)
  }
  return ownCount
}

/** Retain live addons on hide, evicting least-recently-hidden owners under the cap. True tells callers to skip disposal. */
export function tryRetainHiddenPanesWebgl(
  owner: HiddenWebglRetentionOwner,
  livePanes: () => Iterable<ManagedPaneInternal>,
  options: {
    maxContexts: number
    preserveOrderIfRetained?: boolean
    detachDomOnEvict?: boolean
    preferredPaneId?: number | null
    spareOnly?: boolean
    isSync?: SyncFramePredicate
  }
): boolean {
  // Prune zero-context entries so disposed/minimized owners cannot accumulate unbounded bookkeeping.
  let otherTotal = 0
  let existingIndex = -1
  for (let i = retainedEntries.length - 1; i >= 0; i--) {
    const other = retainedEntries[i]
    if (other.owner === owner) {
      existingIndex = i
      continue
    }
    const count = liveContextCount(other)
    if (count === 0) {
      retainedEntries.splice(i, 1)
      if (existingIndex > i) {
        existingIndex -= 1
      }
      continue
    }
    otherTotal += count
  }

  const preservePosition = existingIndex !== -1 && options.preserveOrderIfRetained === true
  const protectedIncomingOwner = preservePosition ? undefined : owner
  const { maxContexts } = options
  const existingEntry = existingIndex !== -1 ? retainedEntries[existingIndex] : undefined
  const entry: RetainedHiddenEntry = {
    owner,
    livePanes,
    detachDomOnEvict: options.detachDomOnEvict ?? existingEntry?.detachDomOnEvict ?? false,
    preferredPaneId: options.preferredPaneId ?? existingEntry?.preferredPaneId,
    speculative: options.spareOnly === true
  }

  let ownCount = liveContextCount(entry)
  if (ownCount === 0 || maxContexts <= 0) {
    return rejectOwner(existingIndex)
  }

  let isSync = options.isSync
  // Spare-only prewarm neighbors fit into remaining slots without ever evicting active workspace tabs.
  if (options.spareOnly === true) {
    const spare = maxContexts - otherTotal
    if (spare <= 0) {
      return rejectOwner(existingIndex)
    }
    if (ownCount > spare) {
      isSync ??= createSyncFramePredicate()
      const remaining =
        ownCount - spare - stripOrdinaryPanesFromEntry(entry, ownCount - spare, isSync)
      if (remaining > 0) {
        stripAnyPanesFromEntry(entry, remaining)
      }
      ownCount = liveContextCount(entry)
      if (ownCount === 0) {
        return rejectOwner(existingIndex)
      }
    }
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }
  // Oversized split layouts retain individual panes up to budget (favoring DEC-2026 and focused pane) and dispose only overflow.
  if (ownCount > maxContexts) {
    isSync ??= createSyncFramePredicate()
    const remaining =
      ownCount - maxContexts - stripOrdinaryPanesFromEntry(entry, ownCount - maxContexts, isSync)
    if (remaining > 0) {
      stripAnyPanesFromEntry(entry, remaining)
    }
    ownCount = liveContextCount(entry)
    if (ownCount === 0) {
      return rejectOwner(existingIndex)
    }
  }

  // Fast path: skip DEC-2026 backlog scans whenever everything fits the cap.
  if (otherTotal + ownCount <= maxContexts) {
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }

  isSync ??= createSyncFramePredicate()
  if (!preservePosition) {
    ownCount = capIncomingOrdinaryForExistingSync(
      entry,
      owner,
      otherTotal,
      ownCount,
      maxContexts,
      isSync
    )
    if (ownCount === 0) {
      return rejectOwner(existingIndex)
    }
  }

  upsertEntry(entry, existingIndex, preservePosition)
  let total = otherTotal + ownCount
  let evictedSelf = false
  // 1. Evict oldest purely ordinary owners first.
  while (total > maxContexts) {
    const idx = findOldestNonSyncEntryIndex(protectedIncomingOwner, isSync)
    if (idx === -1) {
      break
    }
    const [evicted] = retainedEntries.splice(idx, 1)
    total -= liveContextCount(evicted)
    if (evicted === entry) {
      evictedSelf = true
    } else {
      disposeEntryContexts(evicted)
    }
  }
  // 2. Strip ordinary panes from mixed owners in LRU order (incoming last only when genuinely new) before sacrificing any DEC-2026 frame.
  for (let i = 0; i < retainedEntries.length && total > maxContexts; i++) {
    const candidate = retainedEntries[i]
    if (candidate.owner !== protectedIncomingOwner) {
      total -= stripOrdinaryPanesFromEntry(candidate, total - maxContexts, isSync)
    }
  }
  if (!evictedSelf && protectedIncomingOwner !== undefined && total > maxContexts) {
    total -= stripOrdinaryPanesFromEntry(entry, total - maxContexts, isSync)
  }
  // 3. Only if synchronized frames themselves exceed the cap, strip just enough oldest individual contexts in true LRU order.
  for (let i = 0; i < retainedEntries.length && total > maxContexts;) {
    const candidate = retainedEntries[i]
    if (candidate.owner === protectedIncomingOwner) {
      i += 1
      continue
    }
    total -= stripAnyPanesFromEntry(candidate, total - maxContexts)
    if (liveContextCount(candidate) === 0) {
      retainedEntries.splice(i, 1)
      if (candidate === entry) {
        evictedSelf = true
      } else if (candidate.detachDomOnEvict) {
        disposeEntryContexts(candidate)
      }
    } else {
      i += 1
    }
  }
  if (evictedSelf || liveContextCount(entry) === 0) {
    removeEntry(owner)
    return false
  }
  return true
}

/** Drop retention bookkeeping on reveal/destroy; never disposes live addons. */
export function releaseHiddenWebglRetention(owner: HiddenWebglRetentionOwner): void {
  removeEntry(owner)
}
