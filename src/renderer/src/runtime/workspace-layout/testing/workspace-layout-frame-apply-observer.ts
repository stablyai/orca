// Tests install an after-flush store/reference-build observer (installLayoutFrameApplyCheck); release/dev builds install none.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { FrameApplyLiveTitles } from './frame-apply-live-titles'
import type { RetiredLocalPtyIdsByTabId } from '../frames/frame-row-live-bindings'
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
  /** Locally replaced terminals derived for this flush before store writes. */
  retiredLocalPtyIds?: RetiredLocalPtyIdsByTabId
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
