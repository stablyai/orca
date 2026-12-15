import type { ManagedPaneInternal } from '../pane-manager-types'
import { disposeWebgl } from './pane-webgl-renderer'
import type { SyncFramePredicate } from './terminal-webgl-sync-frame-scan'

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
  speculative?: boolean
}

export function liveContextCount(entry: RetainedHiddenEntry): number {
  let count = 0
  for (const pane of entry.livePanes()) {
    if (pane.webglAddon) {
      count += 1
    }
  }
  return count
}

export function hasAnyProtectedSyncPane(
  entry: RetainedHiddenEntry,
  isSync: SyncFramePredicate
): boolean {
  for (const pane of entry.livePanes()) {
    if (isSync(pane)) {
      return true
    }
  }
  return false
}

function disposePaneContext(pane: ManagedPaneInternal): void {
  pane.webglAttachmentDeferred = true
  pane.ligaturesAddon?.clearCache?.()
  disposeWebgl(pane, { detachDomRenderer: true })
}

export function disposeEntryContexts(entry: RetainedHiddenEntry): void {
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
    if (!pane.webglAddon || !matches(pane)) {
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

export function stripOrdinaryPanesFromEntry(
  entry: RetainedHiddenEntry,
  needed: number,
  isSync: SyncFramePredicate
): number {
  return stripMatchingPanesFromEntry(entry, needed, (pane) => !isSync(pane))
}

export function stripAnyPanesFromEntry(entry: RetainedHiddenEntry, needed: number): number {
  return stripMatchingPanesFromEntry(entry, needed, () => true)
}
