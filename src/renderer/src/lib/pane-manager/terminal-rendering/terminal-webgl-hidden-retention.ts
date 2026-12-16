import type { ManagedPaneInternal } from '../pane-manager-types'
import { disposeWebgl } from './pane-webgl-renderer'
import {
  createSyncFramePredicate,
  isPaneHoldingSynchronizedFrame,
  type SyncFramePredicate
} from './terminal-webgl-sync-frame-scan'

export { createSyncFramePredicate, isPaneHoldingSynchronizedFrame, type SyncFramePredicate }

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

/** Identity of the surface whose hidden panes are retained; compared by reference only. */
export type HiddenWebglRetentionOwner = WeakKey

type RetainedHiddenEntry = {
  owner: HiddenWebglRetentionOwner
  livePanes: () => Iterable<ManagedPaneInternal>
  // Full worktree suspension detaches DOM siblings on eviction; tab switches keep DOM panes intact.
  detachDomOnEvict: boolean
}

// LRU: oldest suspend first.
const retainedEntries: RetainedHiddenEntry[] = []

function liveContextCount(entry: RetainedHiddenEntry): number {
  let count = 0
  for (const pane of entry.livePanes()) {
    if (pane.webglAddon) {
      count += 1
    }
  }
  return count
}

function hasAnyProtectedSyncPane(entry: RetainedHiddenEntry, isSync: SyncFramePredicate): boolean {
  for (const pane of entry.livePanes()) {
    if (isSync(pane)) {
      return true
    }
  }
  return false
}

function disposeEntryContexts(entry: RetainedHiddenEntry): void {
  for (const pane of entry.livePanes()) {
    pane.webglAttachmentDeferred = true
    if (pane.webglAddon || entry.detachDomOnEvict) {
      pane.ligaturesAddon?.clearCache?.()
      disposeWebgl(pane, { detachDomRenderer: true })
    }
  }
}

function stripOrdinaryPanesFromEntry(
  entry: RetainedHiddenEntry,
  needed: number,
  isSync: SyncFramePredicate
): number {
  let freed = 0
  for (const pane of entry.livePanes()) {
    if (freed >= needed) {
      break
    }
    if (pane.webglAddon && !isSync(pane)) {
      pane.webglAttachmentDeferred = true
      pane.ligaturesAddon?.clearCache?.()
      disposeWebgl(pane, { detachDomRenderer: true })
      freed += 1
    }
  }
  return freed
}

function stripAnyPanesFromEntry(entry: RetainedHiddenEntry, needed: number): number {
  let freed = 0
  for (const pane of entry.livePanes()) {
    if (freed >= needed) {
      break
    }
    if (pane.webglAddon) {
      pane.webglAttachmentDeferred = true
      pane.ligaturesAddon?.clearCache?.()
      disposeWebgl(pane, { detachDomRenderer: true })
      freed += 1
    }
  }
  return freed
}

function findOldestNonSyncEntryIndex(
  skipOwner: HiddenWebglRetentionOwner | undefined,
  isSync: SyncFramePredicate
): number {
  for (let i = 0; i < retainedEntries.length; i++) {
    const entry = retainedEntries[i]
    if (entry.owner !== skipOwner && !hasAnyProtectedSyncPane(entry, isSync)) {
      return i
    }
  }
  return -1
}

function removeEntry(owner: HiddenWebglRetentionOwner): void {
  const index = retainedEntries.findIndex((entry) => entry.owner === owner)
  if (index !== -1) {
    retainedEntries.splice(index, 1)
  }
}

/** Retain live addons on hide, evicting least-recently-hidden owners under the cap. True tells callers to skip disposal. */
export function tryRetainHiddenPanesWebgl(
  owner: HiddenWebglRetentionOwner,
  livePanes: () => Iterable<ManagedPaneInternal>,
  options: {
    maxContexts: number
    preserveOrderIfRetained?: boolean
    detachDomOnEvict?: boolean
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
  const { maxContexts } = options
  const detachDomOnEvict =
    options.detachDomOnEvict ??
    (existingIndex !== -1 ? retainedEntries[existingIndex].detachDomOnEvict : false)
  const entry: RetainedHiddenEntry = { owner, livePanes, detachDomOnEvict }
  const ownCount = liveContextCount(entry)
  // Dispose empty/oversized owners normally so one tab cannot thrash all retained siblings.
  if (ownCount === 0 || ownCount > maxContexts) {
    if (existingIndex !== -1) {
      retainedEntries.splice(existingIndex, 1)
    }
    return false
  }

  // Fast path: skip DEC-2026 backlog scans whenever everything fits the cap.
  if (otherTotal + ownCount <= maxContexts) {
    if (preservePosition) {
      retainedEntries[existingIndex] = entry
    } else {
      if (existingIndex !== -1) {
        retainedEntries.splice(existingIndex, 1)
      }
      retainedEntries.push(entry)
    }
    return true
  }

  const isSync = options.isSync ?? createSyncFramePredicate()

  // Preflight: scan existing retained owners first and stop as soon as enough ordinary panes cover overflow;
  // only scan incoming panes if existing protected DEC-2026 panes would force rejecting an ordinary incoming owner.
  const overflow = otherTotal + ownCount - maxContexts
  let evictableOrdinary = 0
  let protectedSyncCount = 0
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
          if (!hasAnyProtectedSyncPane(entry, isSync)) {
            if (existingIndex !== -1) {
              retainedEntries.splice(existingIndex, 1)
            }
            return false
          }
          // Incoming owner holds at least one synchronized pane; proceed to eviction/stripping.
          evictableOrdinary = overflow
          break
        }
      } else {
        evictableOrdinary += 1
        if (evictableOrdinary >= overflow) {
          break
        }
      }
    }
    if (evictableOrdinary >= overflow) {
      break
    }
  }

  if (preservePosition) {
    retainedEntries[existingIndex] = entry
  } else {
    if (existingIndex !== -1) {
      retainedEntries.splice(existingIndex, 1)
    }
    retainedEntries.push(entry)
  }

  let total = otherTotal + ownCount
  let evictedSelf = false
  // 1. Evict oldest purely ordinary owners first.
  while (total > maxContexts) {
    const idx = findOldestNonSyncEntryIndex(preservePosition ? undefined : owner, isSync)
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
  // 2. Strip ordinary panes from mixed owners (oldest existing first, then incoming) before sacrificing any DEC-2026 frame.
  if (total > maxContexts) {
    for (let i = 0; i < retainedEntries.length && total > maxContexts; i++) {
      const candidate = retainedEntries[i]
      if (candidate.owner === owner) {
        continue
      }
      total -= stripOrdinaryPanesFromEntry(candidate, total - maxContexts, isSync)
    }
  }
  if (!evictedSelf && total > maxContexts) {
    total -= stripOrdinaryPanesFromEntry(entry, total - maxContexts, isSync)
  }
  // 3. Only if synchronized frames themselves exceed the cap, strip just enough oldest individual contexts instead of evicting whole split tabs.
  if (total > maxContexts) {
    for (let i = 0; i < retainedEntries.length && total > maxContexts;) {
      const candidate = retainedEntries[i]
      if (candidate.owner === owner) {
        i += 1
        continue
      }
      total -= stripAnyPanesFromEntry(candidate, total - maxContexts)
      if (liveContextCount(candidate) === 0) {
        retainedEntries.splice(i, 1)
        if (candidate.detachDomOnEvict) {
          disposeEntryContexts(candidate)
        }
      } else {
        i += 1
      }
    }
  }
  if (evictedSelf) {
    return false
  }
  const retainedCount = liveContextCount(entry)
  if (retainedCount === 0) {
    removeEntry(owner)
    return false
  }
  return true
}

/** Drop retention bookkeeping on reveal/destroy; never disposes live addons. */
export function releaseHiddenWebglRetention(owner: HiddenWebglRetentionOwner): void {
  removeEntry(owner)
}
