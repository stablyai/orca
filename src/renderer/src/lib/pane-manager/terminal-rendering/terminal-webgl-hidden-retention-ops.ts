import type { ManagedPaneInternal } from '../pane-manager-types'
import { isPaneAwaitingWebglAddon } from './pane-webgl-pending'
import { disposeWebgl } from './pane-webgl-renderer'
import { frameEvictionOrder, type GetFrameState } from './terminal-webgl-sync-frame-scan'

/** Identity of the surface whose hidden panes are retained; compared by reference only. */
export type HiddenWebglRetentionOwner = WeakKey

export type RetainedHiddenEntry = {
  owner: HiddenWebglRetentionOwner
  livePanes: () => Iterable<ManagedPaneInternal>
  // Full worktree suspension detaches DOM siblings on eviction; tab switches keep DOM panes intact.
  detachDomOnEvict: boolean
  // Focused pane in split layouts is kept longest when trimming overflow or enforcing caps.
  preferredPaneId?: number | null
  // Held keyboard prewarm neighbors kept in spare capacity yield first whenever a real tab needs a slot.
  speculative: boolean
  hovered?: boolean
}

// A prewarm may still be awaiting the lazy WebGL addon when another manager asks for a slot.
function occupiesSlot(entry: RetainedHiddenEntry, pane: ManagedPaneInternal): boolean {
  return Boolean(pane.webglAddon) || (entry.speculative && isPaneAwaitingWebglAddon(pane))
}

export function liveContextCount(entry: RetainedHiddenEntry): number {
  let count = 0
  for (const pane of entry.livePanes()) {
    if (occupiesSlot(entry, pane)) {
      count += 1
    }
  }
  return count
}

function hasBufferedFrame(entry: RetainedHiddenEntry, frameState: GetFrameState): boolean {
  for (const pane of entry.livePanes()) {
    if (pane.webglAddon && frameState(pane) !== 'idle') {
      return true
    }
  }
  return false
}

export function disposePaneContext(pane: ManagedPaneInternal): void {
  pane.webglAttachmentDeferred = true
  pane.ligaturesAddon?.clearCache?.()
  disposeWebgl(pane, { detachDomRenderer: true })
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

function stripMatchingPanesFromEntry(
  entry: RetainedHiddenEntry,
  needed: number,
  matches: (pane: ManagedPaneInternal) => boolean
): number {
  if (needed <= 0) {
    return 0
  }
  // Dispose non-focused panes before the focused pane so oversized/split tabs keep the active pane warm.
  const regular: ManagedPaneInternal[] = []
  let preferred: ManagedPaneInternal | null = null
  for (const pane of entry.livePanes()) {
    if (!occupiesSlot(entry, pane) || !matches(pane)) {
      continue
    }
    if (entry.preferredPaneId != null && pane.id === entry.preferredPaneId && preferred === null) {
      preferred = pane
    } else {
      regular.push(pane)
    }
  }
  let freed = 0
  for (const pane of regular) {
    if (freed >= needed) {
      return freed
    }
    disposePaneContext(pane)
    freed += 1
  }
  if (freed < needed && preferred) {
    disposePaneContext(preferred)
    freed += 1
  }
  return freed
}

// Hover can borrow one idle slot without dropping an entire split or interrupting a buffered frame.
export function reclaimHoverSlot(
  entries: RetainedHiddenEntry[],
  excluded: ReadonlySet<HiddenWebglRetentionOwner>,
  frameState: GetFrameState,
  allowReal: boolean
): boolean {
  for (const speculative of [true, false]) {
    if (!speculative && !allowReal) {
      break
    }
    for (const entry of entries) {
      if (entry.speculative !== speculative || excluded.has(entry.owner)) {
        continue
      }
      if (stripMatchingPanesFromEntry(entry, 1, (pane) => frameState(pane) === 'idle')) {
        if (!liveContextCount(entry)) {
          entries.splice(entries.indexOf(entry), 1)
        }
        return true
      }
    }
  }
  return false
}

export function trimIncomingEntryToLimit(
  entry: RetainedHiddenEntry,
  ownCount: number,
  limit: number,
  frameState: GetFrameState
): void {
  for (const state of frameEvictionOrder) {
    if (ownCount <= limit) {
      return
    }
    ownCount -= stripMatchingPanesFromEntry(
      entry,
      ownCount - limit,
      (pane) => frameState(pane) === state
    )
  }
}

export function reclaimRetentionTier(
  retainedEntries: RetainedHiddenEntry[],
  excess: number,
  frameState: GetFrameState,
  options: {
    speculative: boolean
    speculativeOwners?: ReadonlySet<HiddenWebglRetentionOwner>
    incoming?: RetainedHiddenEntry
    preservePosition?: boolean
  }
): number {
  const { speculative, speculativeOwners, incoming, preservePosition } = options
  // Keep spare slots warm for the focused split. Whole-owner eviction applies to ordinary real tabs.
  while (!speculative && excess > 0) {
    const index = retainedEntries.findIndex(
      (entry) =>
        !entry.speculative &&
        (entry !== incoming || preservePosition === true) &&
        !hasBufferedFrame(entry, frameState)
    )
    if (index === -1) {
      break
    }
    const [evicted] = retainedEntries.splice(index, 1)
    excess -= liveContextCount(evicted)
    if (evicted !== incoming) {
      disposeEntryContexts(evicted)
    }
  }

  // The incoming owner is already in LRU order and must yield pending writes to real DEC holds too.
  for (const state of frameEvictionOrder) {
    for (let i = 0; i < retainedEntries.length && excess > 0;) {
      const entry = retainedEntries[i]
      if (
        entry.speculative !== speculative ||
        (speculativeOwners && !speculativeOwners.has(entry.owner))
      ) {
        i += 1
        continue
      }
      excess -= stripMatchingPanesFromEntry(entry, excess, (pane) => frameState(pane) === state)
      if (liveContextCount(entry) === 0) {
        retainedEntries.splice(i, 1)
        if (entry !== incoming && entry.detachDomOnEvict) {
          disposeEntryContexts(entry)
        }
      } else {
        i += 1
      }
    }
  }
  return excess
}
