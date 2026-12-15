import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  liveContextCount,
  reclaimRetentionTier,
  stripOrdinaryPanesFromEntry,
  trimIncomingEntryToLimit,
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
  if (preservePosition && existingIndex !== -1) {
    retainedEntries[existingIndex] = entry
    return
  }
  if (existingIndex !== -1) {
    retainedEntries.splice(existingIndex, 1)
  }
  retainedEntries.push(entry)
}

function enforceExistingCap(
  otherTotal: number,
  maxContexts: number,
  isSync: SyncFramePredicate
): void {
  const cap = Math.max(0, maxContexts)
  if (otherTotal <= cap) {
    return
  }
  const afterSpeculative = reclaimRetentionTier(retainedEntries, cap, otherTotal, isSync, {
    speculativeOnly: true
  }).total
  if (afterSpeculative > cap) {
    reclaimRetentionTier(retainedEntries, cap, afterSpeculative, isSync, { speculativeOnly: false })
  }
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
    if (other.owner === owner || other.speculative) {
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
  let isSync = options.isSync

  // Spare-only prewarm neighbors fit into remaining slots without ever evicting active workspace tabs or shrinking caps.
  if (options.spareOnly === true) {
    const spare = maxContexts - otherTotal
    if (ownCount === 0 || spare <= 0) {
      return rejectOwner(existingIndex)
    }
    if (ownCount > spare) {
      isSync ??= createSyncFramePredicate()
      ownCount = trimIncomingEntryToLimit(entry, ownCount, spare, isSync)
      if (ownCount === 0) {
        return rejectOwner(existingIndex)
      }
    }
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }

  // Real hides enforce reduced caps (e.g. 6->4 on full worktree hide) even when the hiding owner cannot be admitted.
  if (ownCount === 0 || maxContexts <= 0) {
    rejectOwner(existingIndex)
    if (otherTotal > Math.max(0, maxContexts)) {
      isSync ??= createSyncFramePredicate()
      enforceExistingCap(otherTotal, maxContexts, isSync)
    }
    return false
  }

  // Oversized split layouts retain individual panes up to budget (favoring DEC-2026 and focused pane) and dispose only overflow.
  if (ownCount > maxContexts) {
    isSync ??= createSyncFramePredicate()
    ownCount = trimIncomingEntryToLimit(entry, ownCount, maxContexts, isSync)
    if (ownCount === 0) {
      rejectOwner(existingIndex)
      enforceExistingCap(otherTotal, maxContexts, isSync)
      return false
    }
  }

  // Fast path: skip DEC-2026 checks whenever everything already fits the cap.
  if (otherTotal + ownCount <= maxContexts) {
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }

  isSync ??= createSyncFramePredicate()
  // Reclaim speculative prewarm capacity first (applying sync priority within the speculative tier) before counting protected real owners.
  otherTotal = reclaimRetentionTier(
    retainedEntries,
    Math.max(0, maxContexts - ownCount),
    otherTotal,
    isSync,
    { speculativeOnly: true, skipOwner: owner }
  ).total
  existingIndex = retainedEntries.findIndex((candidate) => candidate.owner === owner)
  if (otherTotal + ownCount <= maxContexts) {
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }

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
      rejectOwner(existingIndex)
      enforceExistingCap(otherTotal, maxContexts, isSync)
      return false
    }
  }

  upsertEntry(entry, existingIndex, preservePosition)
  const { evictedSelf } = reclaimRetentionTier(
    retainedEntries,
    maxContexts,
    otherTotal + ownCount,
    isSync,
    { speculativeOnly: false, skipOwner: protectedIncomingOwner, incomingEntry: entry }
  )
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
