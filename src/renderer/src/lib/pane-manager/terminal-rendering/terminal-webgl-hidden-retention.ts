import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  disposeEntryContexts,
  liveContextCount,
  reclaimRetentionTier,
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

// A partially retained split can own both real and speculative contexts without moving its real LRU entry.
export function reserveHiddenWebglPrewarm(
  owner: PrewarmManager,
  candidates: ManagedPaneInternal[]
): ManagedPaneInternal[] {
  const spare =
    maxRetainedHiddenWebglContexts('tab') -
    retainedEntries.reduce((sum, entry) => sum + liveContextCount(entry), 0)
  if (spare <= 0 || !candidates.length) {
    return []
  }
  const preferredPaneId = owner.getActivePane()?.id
  const preferred = candidates.find((pane) => pane.id === preferredPaneId)
  const selected = (
    preferred ? [preferred, ...candidates.filter((pane) => pane !== preferred)] : candidates
  ).slice(0, spare)
  for (const pane of selected) {
    pane.webglAttachmentDeferred = false
  }
  const real = retainedEntries.find((entry) => entry.owner === owner && !entry.speculative)
  if (real) {
    const retained = Array.from(real.livePanes()).filter((pane) => pane.webglAddon)
    real.livePanes = liveSubset(owner, retained)
  }
  const existing = retainedEntries.find((entry) => entry.owner === owner && entry.speculative)
  if (existing) {
    existing.livePanes = liveSubset(owner, [...existing.livePanes(), ...selected])
    existing.preferredPaneId = preferredPaneId
  } else {
    retainedEntries.push({
      owner,
      livePanes: liveSubset(owner, selected),
      preferredPaneId,
      detachDomOnEvict: true,
      speculative: true
    })
  }
  return selected
}

export function expireHiddenWebglPrewarm(owner: HiddenWebglRetentionOwner): void {
  const index = retainedEntries.findIndex((entry) => entry.owner === owner && entry.speculative)
  if (index !== -1) {
    const [expired] = retainedEntries.splice(index, 1)
    disposeEntryContexts(expired)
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
  const { maxContexts } = options
  const existingEntry = existingIndex !== -1 ? retainedEntries[existingIndex] : undefined
  const entry: RetainedHiddenEntry = {
    owner,
    livePanes,
    detachDomOnEvict: options.detachDomOnEvict ?? existingEntry?.detachDomOnEvict ?? false,
    preferredPaneId: options.preferredPaneId ?? existingEntry?.preferredPaneId,
    speculative: options.spareOnly === true
  }

  const ownCount = liveContextCount(entry)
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

  // Real hides enforce reduced caps even when this owner cannot be admitted.
  if (ownCount > 0) {
    upsertEntry(entry, existingIndex, preservePosition)
  } else {
    rejectOwner(existingIndex)
  }
  let excess = otherTotal + ownCount - Math.max(0, maxContexts)
  if (excess <= 0) {
    return ownCount > 0
  }
  const frameState = createFrameStateReader()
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
