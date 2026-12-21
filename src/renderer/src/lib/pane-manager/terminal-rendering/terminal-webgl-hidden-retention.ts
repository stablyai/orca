import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  disposePaneContext,
  liveContextCount,
  reclaimRetentionTier,
  reclaimHoverSlot,
  trimIncomingEntryToLimit,
  type HiddenWebglRetentionOwner,
  type RetainedHiddenEntry
} from './terminal-webgl-hidden-retention-ops'
import { createFrameStateReader } from './terminal-webgl-sync-frame-scan'

export type { HiddenWebglRetentionOwner }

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

export type PrewarmManager = {
  forEachInternalPane: (visit: (pane: ManagedPaneInternal) => void) => boolean
  getActivePane: () => { id: number } | null
}

function liveSubset(
  manager: PrewarmManager,
  panes: Iterable<ManagedPaneInternal>
): RetainedHiddenEntry['livePanes'] {
  const members = new WeakSet(panes)
  return () => {
    const live: ManagedPaneInternal[] = []
    manager.forEachInternalPane((pane) => {
      if (members.has(pane)) {
        live.push(pane)
      }
    })
    return live
  }
}

export type PrewarmFocus = PrewarmManager | 'pending' | null
export type PrewarmCandidate = { owner: PrewarmManager; pane: ManagedPaneInternal }

// A late focused manager needs a slot even if another worktree warms in the meantime.
const pendingFocus = new Set<symbol>()

export function releasePendingWebglPrewarm(lease: symbol): void {
  pendingFocus.delete(lease)
}

export function reserveHiddenWebglPrewarm(
  candidates: PrewarmCandidate[],
  tryAttach: (pane: ManagedPaneInternal, transferSlot?: () => boolean) => boolean,
  lease: symbol,
  focus: PrewarmFocus,
  orderedManagers: PrewarmManager[],
  hovered: boolean
): void {
  const limit = maxRetainedHiddenWebglContexts('tab')
  const prioritizeHover = hovered && limit === MAX_RETAINED_DESKTOP_TAB_CONTEXTS
  let spare = limit - retainedEntries.reduce((sum, entry) => sum + liveContextCount(entry), 0)
  if (focus !== 'pending') {
    pendingFocus.delete(lease)
  } else if (spare > pendingFocus.size) {
    pendingFocus.add(lease)
  }
  const frameState = createFrameStateReader()
  const excluded = new Set(orderedManagers)
  for (const { owner, pane } of candidates) {
    const full = spare <= pendingFocus.size
    const focused = owner === focus && pane.id === owner.getActivePane()?.id
    if (full && !prioritizeHover && (!focused || orderedManagers.length < 2)) {
      break
    }
    const transferSlot = (): boolean => {
      // A hover restart can lose the reservation but still owns its speculative siblings.
      if (
        focused &&
        orderedManagers.length > 1 &&
        reclaimRetentionTier(retainedEntries, 1, frameState, {
          speculative: true,
          speculativeOwners: new Set(orderedManagers.slice(1))
        }) === 0
      ) {
        spare += 1
        return true
      }
      if (prioritizeHover && reclaimHoverSlot(retainedEntries, excluded, frameState, focused)) {
        spare += 1
        return true
      }
      return false
    }
    if (tryAttach(pane, full ? transferSlot : undefined)) {
      recordPrewarmedPane(owner, pane, prioritizeHover)
      spare -= 1
    }
  }
}

// A partially retained split can own both real and speculative contexts without moving its real LRU entry.
function recordPrewarmedPane(
  owner: PrewarmManager,
  pane: ManagedPaneInternal,
  hovered: boolean
): void {
  const real = retainedEntries.find((entry) => entry.owner === owner && !entry.speculative)
  if (real) {
    const retained = Array.from(real.livePanes()).filter(
      (other) => other !== pane && other.webglAddon
    )
    real.livePanes = liveSubset(owner, retained)
  }
  const preferredPaneId = owner.getActivePane()?.id
  const existing = retainedEntries.find((entry) => entry.owner === owner && entry.speculative)
  if (existing) {
    existing.livePanes = liveSubset(owner, [...existing.livePanes(), pane])
    existing.preferredPaneId = preferredPaneId
    existing.hovered ||= hovered
  } else {
    retainedEntries.push({
      owner,
      livePanes: liveSubset(owner, [pane]),
      preferredPaneId,
      detachDomOnEvict: true,
      speculative: true,
      hovered
    })
  }
}

export function expireHiddenWebglPrewarm(owner: PrewarmManager): void {
  const index = retainedEntries.findIndex((entry) => entry.owner === owner && entry.speculative)
  // Reuse a completed hover until pressure, without promoting it ahead of real tabs.
  const cached = retainedEntries[index]
  if (cached && (!cached.hovered || !liveContextCount(cached))) {
    retainedEntries.splice(index, 1)
  }
  const real = retainedEntries.find((entry) => entry.owner === owner && !entry.speculative)
  const retained = new Set(real?.livePanes())
  if (cached?.hovered) {
    for (const pane of cached.livePanes()) {
      retained.add(pane)
    }
  }
  owner.forEachInternalPane((pane) => {
    if (!retained.has(pane) && pane.webglAddon) {
      disposePaneContext(pane)
    }
  })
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
  }
): boolean {
  // Prune zero-context entries so disposed/minimized owners cannot accumulate unbounded bookkeeping.
  let otherTotal = 0
  let existingIndex = -1
  for (let i = retainedEntries.length - 1; i >= 0; i--) {
    const other = retainedEntries[i]
    if (other.owner === owner) {
      if (other.speculative && !options.spareOnly) {
        retainedEntries.splice(i, 1)
        continue
      }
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
  const maxContexts = Math.max(0, options.maxContexts)
  const existingEntry = existingIndex !== -1 ? retainedEntries[existingIndex] : undefined
  const entry: RetainedHiddenEntry = {
    owner,
    livePanes,
    detachDomOnEvict: options.detachDomOnEvict ?? existingEntry?.detachDomOnEvict ?? false,
    preferredPaneId: options.preferredPaneId ?? existingEntry?.preferredPaneId,
    speculative: options.spareOnly === true
  }

  let ownCount = liveContextCount(entry)
  if (entry.speculative) {
    const spare = maxContexts - otherTotal
    if (ownCount === 0 || spare <= 0) {
      return rejectOwner(existingIndex)
    }
    if (ownCount > spare) {
      trimIncomingEntryToLimit(entry, ownCount, spare, createFrameStateReader())
    }
    upsertEntry(entry, existingIndex, preservePosition)
    return true
  }

  // Trim oversized splits in place before ordinary LRU eviction, including on a reduced worktree cap.
  const frameState = createFrameStateReader()
  if (ownCount > maxContexts) {
    trimIncomingEntryToLimit(entry, ownCount, maxContexts, frameState)
    ownCount = liveContextCount(entry)
  }

  // Real hides enforce reduced caps even when this owner cannot be admitted.
  if (ownCount > 0) {
    upsertEntry(entry, existingIndex, preservePosition)
  } else {
    rejectOwner(existingIndex)
  }
  let excess = otherTotal + ownCount - maxContexts
  if (excess <= 0) {
    return ownCount > 0
  }
  excess = reclaimRetentionTier(retainedEntries, excess, frameState, { speculative: true })
  if (excess > 0) {
    reclaimRetentionTier(retainedEntries, excess, frameState, {
      speculative: false,
      incoming: entry,
      preservePosition
    })
  }
  return retainedEntries.includes(entry)
}

/** Drop retention bookkeeping on reveal/destroy; never disposes live addons. */
export function releaseHiddenWebglRetention(owner: HiddenWebglRetentionOwner): void {
  for (let i = retainedEntries.length - 1; i >= 0; i--) {
    if (retainedEntries[i].owner === owner) {
      retainedEntries.splice(i, 1)
    }
  }
}
