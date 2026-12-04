// Accumulate per-record changes until flush. Bindings/live titles apply alone; other records require a workspace build.

import type { TerminalTabTitleUpdate } from '@/store/terminals/tabs/presentation/terminal-tab-title-batch'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { liveTitleUpdates } from './workspace-layout-frame-changes'
import {
  sameJson,
  sameJsonExcluding
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  WorkspaceLayoutChangeFrame,
  WorkspaceLayoutRecordsFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneTree,
  WorkspaceLayoutRecordChange
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { verifyRendererUnshownTracking } from '../testing/renderer-layout-cache-oracle-harness'

export type PendingWorkspaceChanges = {
  rebuild: boolean
  /** Terminal entity id → the tab as the store last showed it, for tabs whose live titles changed. */
  titled: Map<string, PublishedTab>
  /** Whether any pane's binding changed. */
  rebound: boolean
}

export function pendingWorkspaceChanges(
  pending: Map<string, PendingWorkspaceChanges>,
  key: string
): PendingWorkspaceChanges {
  let changes = pending.get(key)
  if (!changes) {
    changes = { rebuild: false, titled: new Map(), rebound: false }
    pending.set(key, changes)
  }
  return changes
}

const LIVE_PANE_FIELDS = new Set(['liveTitle', 'ptyId', 'ptyGeneration'])

/** Whether two pane trees match outside their panes' live titles and bindings. */
function sameUnboundPaneTree(
  a: Pick<PublishedPaneTree, 'root' | 'chatLeafId' | 'panes'>,
  b: Pick<PublishedPaneTree, 'root' | 'chatLeafId' | 'panes'>
): boolean {
  if (a === b) {
    return true
  }
  return (
    a.chatLeafId === b.chatLeafId &&
    a.panes.length === b.panes.length &&
    sameJson(a.root, b.root) &&
    a.panes.every((pane, index) => sameJsonExcluding(pane, b.panes[index], LIVE_PANE_FIELDS))
  )
}

function holdsLeaf(layouts: readonly PublishedWorkspaceLayout[], leafId: string): boolean {
  return layouts.some((layout) =>
    layout.tabs.some((tab) => tab.terminal?.panes.some((pane) => pane.leafId === leafId))
  )
}

/** Adds one records change to what `pending` holds; `before` is the cache's copy it applied to. */
function notePendingRecordChange(
  pending: PendingWorkspaceChanges,
  before: PublishedWorkspaceLayout,
  after: PublishedWorkspaceLayout,
  change: Extract<WorkspaceLayoutRecordChange, { change: 'records' }>
): void {
  if (
    change.workspace ||
    change.tabs ||
    change.editorFiles ||
    change.editorDrafts ||
    change.browserTabs
  ) {
    pending.rebuild = true
  }
  if (change.paneTrees?.removed?.length) {
    pending.rebuild = true
  }
  for (const tree of change.paneTrees?.set ?? []) {
    const shown = before.tabs.find((tab) => tab.id === tree.tabId)
    if (!shown?.terminal || !sameUnboundPaneTree(shown.terminal, tree)) {
      pending.rebuild = true
    } else if (!pending.titled.has(shown.entityId)) {
      pending.titled.set(shown.entityId, shown)
    }
  }
  for (const leafId of [
    ...(change.bindings?.set ?? []).map((binding) => binding.leafId),
    ...(change.bindings?.removed ?? [])
  ]) {
    if (holdsLeaf([after, before], leafId)) {
      pending.rebound = true
    } else {
      pending.rebuild = true
    }
  }
}

/** Compare records against prior cache; new, whole or removed workspaces leave shown so next drawing uses a full build. */
export function notePendingRecordsFrame(
  pending: Map<string, PendingWorkspaceChanges>,
  shown: Set<string>,
  previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
  after: WorkspaceLayoutCache,
  frame: WorkspaceLayoutRecordsFrame
): void {
  for (const change of frame.workspaces) {
    const shownLayout = previous.get(change.key)
    const next = after[change.key]
    if (change.change !== 'records' || !shownLayout || !next) {
      shown.delete(change.key)
    } else {
      notePendingRecordChange(
        pendingWorkspaceChanges(pending, change.key),
        shownLayout,
        next,
        change
      )
    }
  }
}

export function syncUnshownKeys(
  cache: WorkspaceLayoutCache,
  shown: Set<string>,
  unshown: Set<string>
): void {
  unshown.clear()
  for (const key of shown) {
    if (!(key in cache)) {
      shown.delete(key)
    }
  }
  for (const key in cache) {
    if (!shown.has(key)) {
      unshown.add(key)
    }
  }
}

/** Update `shown`, `unshown`, and `pending` for a frame against the prior entries it changed. */
export function noteWorkspaceLayoutFrame(
  pending: Map<string, PendingWorkspaceChanges>,
  shown: Set<string>,
  unshown: Set<string>,
  previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
  after: WorkspaceLayoutCache,
  frame: WorkspaceLayoutChangeFrame,
  snapshotReceived: boolean
): void {
  switch (frame.type) {
    case 'snapshot':
      if (snapshotReceived) {
        shown.clear()
      }
      syncUnshownKeys(after, shown, unshown)
      break
    case 'workspace':
      shown.delete(frame.key)
      unshown.add(frame.key)
      break
    case 'removed':
      shown.delete(frame.key)
      unshown.delete(frame.key)
      pending.delete(frame.key)
      break
    case 'records':
      notePendingRecordsFrame(pending, shown, previous, after, frame)
      for (const change of frame.workspaces) {
        if (Object.hasOwn(after, change.key)) {
          if (!shown.has(change.key)) {
            unshown.add(change.key)
          }
        } else {
          shown.delete(change.key)
          unshown.delete(change.key)
          pending.delete(change.key)
        }
      }
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRendererUnshownTracking(after, shown, unshown, `receive:${frame.type}`)
  }
}

export function collectFlushCandidates(
  cache: WorkspaceLayoutCache,
  shown: ReadonlySet<string>,
  unshown: ReadonlySet<string>,
  pending: ReadonlyMap<string, PendingWorkspaceChanges>
): Set<string> {
  const candidates = new Set<string>(unshown)
  for (const key of pending.keys()) {
    candidates.add(key)
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRendererUnshownTracking(cache, shown, unshown, 'before-flush', pending, candidates)
  }
  return candidates
}

export type ClassifiedFlushWorkspaces = {
  changed: string[]
  fullBuilt: string[]
  workspaceBuilt: string[]
  rebound: string[]
  titleUpdates: TerminalTabTitleUpdate[]
}

/** Partition flush candidates into full builds, workspace rebuilds, rebinds, and live title updates. */
export function classifyFlushWorkspaces(
  cache: WorkspaceLayoutCache,
  shown: Set<string>,
  unshown: Set<string>,
  pending: Map<string, PendingWorkspaceChanges>,
  drawn: (key: string) => boolean,
  activeLeafIdOf: (tabId: string) => string | null | undefined
): ClassifiedFlushWorkspaces {
  const changed: string[] = []
  const fullBuilt: string[] = []
  const workspaceBuilt: string[] = []
  const rebound: string[] = []
  const titleUpdates: TerminalTabTitleUpdate[] = []
  for (const key of collectFlushCandidates(cache, shown, unshown, pending)) {
    const layout = Object.hasOwn(cache, key) ? cache[key] : undefined
    if (!layout) {
      shown.delete(key)
      unshown.delete(key)
      continue
    }
    const changes = pending.get(key)
    if (!drawn(key)) {
      if (changes) {
        shown.delete(key)
        unshown.add(key)
      }
      continue
    }
    if (shown.has(key) && !changes) {
      unshown.delete(key)
      continue
    }
    changed.push(key)
    if (!shown.has(key)) {
      fullBuilt.push(key)
    } else if (changes?.rebuild) {
      workspaceBuilt.push(key)
    } else if (changes) {
      titleUpdates.push(...liveTitleUpdates(changes.titled, layout, activeLeafIdOf))
      if (changes.rebound) {
        rebound.push(key)
      }
    }
  }
  pending.clear()
  return { changed, fullBuilt, workspaceBuilt, rebound, titleUpdates }
}

export function markWorkspacesShown(
  cache: WorkspaceLayoutCache,
  shown: Set<string>,
  unshown: Set<string>,
  paneTreeKeys: Set<string>,
  builtKeys: readonly string[]
): void {
  for (const key of builtKeys) {
    if (!cache[key]) {
      continue
    }
    shown.add(key)
    unshown.delete(key)
    // Against the store, not the frame: a held tab's tree may lag the pane trees drawn since.
    paneTreeKeys.add(key)
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRendererUnshownTracking(cache, shown, unshown, 'after-flush')
  }
}

export function markWorkspacesUnshown(
  cache: WorkspaceLayoutCache,
  shown: Set<string>,
  unshown: Set<string>,
  keys: Iterable<string>
): void {
  for (const key of keys) {
    shown.delete(key)
    if (key in cache) {
      unshown.add(key)
    }
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRendererUnshownTracking(cache, shown, unshown, 'redraw')
  }
}
