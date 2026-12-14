// Tests install an after-flush store/reference-build observer (installLayoutFrameApplyCheck); release/dev builds install none.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { FrameTitleChanges } from '../frames/frame-title-changes'
import type {
  LayoutFrameBuildHolds,
  LayoutFrameBuildPatch
} from '../frames/workspace-layout-frame-builds'
import type { FrameApplyLiveTitles } from './frame-apply-live-titles'
import { verifyRendererFrameApply } from './renderer-layout-cache-oracle-harness'
import { isRendererLayoutCacheOracleEnabled } from './renderer-open-files-oracle-harness'

export type LayoutFrameApplyObservation = {
  before: AppState
  after: AppState
  /** Pure flush output before synchronous store subscribers run, when no live title updates ran. */
  applied?: AppState
  cache: WorkspaceLayoutCache
  changed: readonly string[]
  /** Of those, the ones built in full and the ones built from the store's view. */
  fullBuilt: readonly string[]
  workspaceBuilt: readonly string[]
  /** The window's own fields each new row took (each intent is taken once). */
  rowFieldsTaken: ReadonlyMap<string, Partial<TerminalTab>>
  /** The tabs the flush's builds kept as drawn. */
  held: HeldDrawnTabs
  /** Which client-hosted browser tabs the frame source hides. */
  hidesHosted: 'desktopOnly' | 'everyHosted'
  /** Whether the frame source binds terminal rows to live terminals before mount. */
  bindsRows?: boolean
  /** `state` with the moved tabs selected whose selection the flush wrote with its frame (each
   *  intent is taken once), as the flush selected them. */
  selectTakenMovedTabs: (state: AppState) => AppState
  /** The titles the tab bar shows over the store's rows, before and after the flush. */
  liveTitles?: FrameApplyLiveTitles
}

type LayoutFrameApplyObserver = (observation: LayoutFrameApplyObservation) => void

let observer: LayoutFrameApplyObserver | null = null

export function observeLayoutFrameApply(next: LayoutFrameApplyObserver | null): void {
  observer = next
}

export function layoutFrameApplyObserver(): LayoutFrameApplyObserver | null {
  return observer
}

/** True only when a test observer or the layout-cache oracle will inspect the observation. */
export function isLayoutFrameApplyObserved(): boolean {
  return observer !== null || isRendererLayoutCacheOracleEnabled()
}

export function notifyLayoutFrameApplied(observation: LayoutFrameApplyObservation): void {
  observer?.(observation)
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRendererFrameApply(observation)
  }
}

/** Notify test/e2e frame-apply observers (including the ORCA_LAYOUT_CACHE_ORACLE full-recompute check). */
export function notifyFlushApplied(args: {
  base: AppState
  after: AppState
  patch: LayoutFrameBuildPatch
  treePatch: LayoutFrameBuildPatch
  titles: FrameTitleChanges
  cache: WorkspaceLayoutCache
  changed: readonly string[]
  fullBuilt: readonly string[]
  workspaceBuilt: readonly string[]
  rowFieldsTaken: LayoutFrameApplyObservation['rowFieldsTaken']
  holds: LayoutFrameBuildHolds
  selectTakenMovedTabs: (nextState: AppState) => AppState
  liveTitles: LayoutFrameApplyObservation['liveTitles'] | null
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isLayoutFrameApplyObserved()
  ) {
    return
  }
  notifyLayoutFrameApplied({
    before: args.base,
    after: args.after,
    ...(args.titles.updates.length === 0 && args.titles.dropped.length === 0
      ? { applied: args.selectTakenMovedTabs({ ...args.base, ...args.patch, ...args.treePatch }) }
      : {}),
    cache: args.cache,
    changed: args.changed,
    fullBuilt: args.fullBuilt,
    workspaceBuilt: args.workspaceBuilt,
    rowFieldsTaken: args.rowFieldsTaken,
    held: args.holds.held,
    hidesHosted: args.holds.hidesHosted,
    bindsRows: args.holds.bindsRows,
    selectTakenMovedTabs: args.selectTakenMovedTabs,
    ...(args.liveTitles ? { liveTitles: args.liveTitles } : {})
  })
}
