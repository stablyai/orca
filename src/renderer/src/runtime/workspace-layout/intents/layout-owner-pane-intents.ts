import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabDragActivationSnapshot } from '@/store/slices/tabs/tabs-slice-contract'

/** Intents outlive their frame only when a tab never mounts again; keep the newest few. */
const MAX_INTENTS = 64

/** 'user': the user's close, with its status and launch clean-up. 'exit': its terminal ended. */
export type PaneCloseKind = 'user' | 'exit'

const closing = new Map<string, { tabId: string; kind: PaneCloseKind }>()

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_INTENTS) {
    map.delete(map.keys().next().value!)
  }
}

export function expectPaneToClose(tabId: string, leafId: string, kind: PaneCloseKind): () => void {
  const intent = { tabId, kind }
  remember(closing, leafId, intent)
  return () => {
    if (closing.get(leafId) === intent) {
      closing.delete(leafId)
    }
  }
}

const focused = new Map<string, { tabId: string }>()

/** The user's own split in this window, whose new pane takes keyboard focus when drawn. */
export function expectPaneToMountFocused(tabId: string, leafId: string): () => void {
  const intent = { tabId }
  remember(focused, leafId, intent)
  return () => {
    if (focused.get(leafId) === intent) {
      focused.delete(leafId)
    }
  }
}

export function takePaneMountFocused(tabId: string, leafId: string): boolean {
  if (focused.get(leafId)?.tabId !== tabId) {
    return false
  }
  focused.delete(leafId)
  return true
}

/** A cold tab can mount with the new pane already in the tree, bypassing insertion. */
export function takeRestoredPaneFocus(
  tabId: string,
  panes: ReadonlyMap<string, number>
): number | undefined {
  let requested: number | undefined
  for (const [leafId, intent] of focused) {
    if (intent.tabId === tabId && panes.has(leafId)) {
      focused.delete(leafId)
      requested = panes.get(leafId)
    }
  }
  return requested
}

type OwnSplit = {
  tabId: string
  sourceLeafId: string
  newLeafId?: string
  /** Leaves whose being active means the user has not moved away since this split. */
  expectedActiveLeafIds: string[]
}

/** Oldest first: each split of a tab waits for its own frame. */
const ownSplits = new Set<OwnSplit>()

/**
 * The user's own split on a paired server; its frame may land before the reply naming the new leaf.
 * Settle with that leaf to match only its frame, or with none to drop a failed split.
 */
export function expectOwnSplitPane(
  tabId: string,
  sourceLeafId: string
): (newLeafId?: string) => void {
  const split: OwnSplit = { tabId, sourceLeafId, expectedActiveLeafIds: [sourceLeafId] }
  ownSplits.add(split)
  if (ownSplits.size > MAX_INTENTS) {
    ownSplits.delete(ownSplits.values().next().value!)
  }
  return (newLeafId) => {
    split.newLeafId = newLeafId
    if (!newLeafId) {
      ownSplits.delete(split)
    }
  }
}

/** The active leaves this pane may take over from, or null when no split of the user's added it. */
export function takeOwnSplitPane(
  tabId: string,
  added: { newLeafId: string; sourceLeafIds: readonly string[] }
): readonly string[] | null {
  const pending = [...ownSplits].filter((split) => split.tabId === tabId)
  const taken =
    pending.find((split) => split.newLeafId === added.newLeafId) ??
    pending.find((split) => !split.newLeafId && added.sourceLeafIds.includes(split.sourceLeafId))
  if (!taken) {
    return null
  }
  ownSplits.delete(taken)
  // The next split of the same pane finds this one's new pane active, not their shared source.
  for (const later of pending.slice(pending.indexOf(taken) + 1)) {
    if (later.sourceLeafId === taken.sourceLeafId) {
      later.expectedActiveLeafIds.push(added.newLeafId)
    }
  }
  return taken.expectedActiveLeafIds
}

/** Of these panes, how many no close of this window's is about to take. */
export function panesLeftAfterPendingCloses(tabId: string, leafIds: readonly string[]): number {
  return leafIds.filter((leafId) => closing.get(leafId)?.tabId !== tabId).length
}

export function takePaneCloseIntent(tabId: string, leafId: string): PaneCloseKind | null {
  const intent = closing.get(leafId)
  if (intent?.tabId !== tabId) {
    return null
  }
  closing.delete(leafId)
  return intent.kind
}

/** Row fields only this window knows, for a tab main's frame will create. */
export type TabRowFields = Pick<TerminalTab, 'pendingActivationSpawn'>

const rowFields = new Map<string, TabRowFields>()

export function expectTabRowFields(tabId: string, fields: TabRowFields): () => void {
  remember(rowFields, tabId, fields)
  return () => {
    if (rowFields.get(tabId) === fields) {
      rowFields.delete(tabId)
    }
  }
}

export function takeTabRowFields(tabId: string): TabRowFields | null {
  const fields = rowFields.get(tabId) ?? null
  rowFields.delete(tabId)
  return fields
}

/**
 * A tab the user moved out of `fromGroupId`, selected in the frame flush that shows it moved (L120).
 * `selection` is the workspace's selection the move left (null until known); any other selection
 * by then means the user chose since, and the intent is dropped.
 */
export type MovedTabSelection = {
  worktreeId: string
  tabId: string
  fromGroupId: string
  selection: string | null
}

const movedTabSelections = new Map<string, MovedTabSelection>()

/** A newer move in the workspace replaces any older one's; the returned call drops this one. */
export function expectMovedTabSelection(intent: MovedTabSelection): () => void {
  for (const [tabId, other] of movedTabSelections) {
    if (other.worktreeId === intent.worktreeId) {
      movedTabSelections.delete(tabId)
    }
  }
  remember(movedTabSelections, intent.tabId, intent)
  return () => {
    if (movedTabSelections.get(intent.tabId) === intent) {
      movedTabSelections.delete(intent.tabId)
    }
  }
}

export function pendingMovedTabSelections(): readonly MovedTabSelection[] {
  return [...movedTabSelections.values()]
}

export function dropMovedTabSelection(intent: MovedTabSelection): void {
  if (movedTabSelections.get(intent.tabId) === intent) {
    movedTabSelections.delete(intent.tabId)
  }
}

/**
 * A tab this window asked main to create, selected in the frame flush that first draws it.
 * `selection` is the workspace's focused selection at send; any change before the frame lands drops it.
 */
export type CreatedTabSelection = {
  worktreeId: string
  tabId: string
  selection: string
}

const createdTabSelections = new Map<string, CreatedTabSelection>()

/** A newer create in the workspace replaces any older pending selection; the returned call drops this one. */
export function expectCreatedTabSelection(intent: CreatedTabSelection): () => void {
  for (const [tabId, other] of createdTabSelections) {
    if (other.worktreeId === intent.worktreeId) {
      createdTabSelections.delete(tabId)
    }
  }
  remember(createdTabSelections, intent.tabId, intent)
  return () => {
    if (createdTabSelections.get(intent.tabId) === intent) {
      createdTabSelections.delete(intent.tabId)
    }
  }
}

export function pendingCreatedTabSelections(): readonly CreatedTabSelection[] {
  return [...createdTabSelections.values()]
}

export function hasPendingCreatedTabSelection(tabId: string): boolean {
  return createdTabSelections.has(tabId)
}

export function dropCreatedTabSelection(intent: CreatedTabSelection): void {
  if (createdTabSelections.get(intent.tabId) === intent) {
    createdTabSelections.delete(intent.tabId)
  }
}

export function dropCreatedTabSelectionById(tabId: string): void {
  createdTabSelections.delete(tabId)
}

/** Explicit activation in a workspace supersedes any pending created-tab selection for another tab. */
export function clearCreatedTabSelectionsForWorktree(
  worktreeId: string,
  exceptTabId?: string
): void {
  for (const [tabId, intent] of createdTabSelections) {
    if (intent.worktreeId === worktreeId && tabId !== exceptTabId) {
      createdTabSelections.delete(tabId)
    }
  }
}

export type PendingCreatedTabOutcome = 'main' | 'local' | 'dropped'

/** A main-first terminal tab create still in flight so immediate follow-up mutations can route to it. */
export type PendingCreatedTab = {
  worktreeId: string
  tabId: string
  settled: Promise<PendingCreatedTabOutcome>
}

const pendingCreatedTabs = new Map<string, PendingCreatedTab>()

export function registerPendingCreatedTab(
  worktreeId: string,
  tabId: string
): (outcome: PendingCreatedTabOutcome, immediate?: boolean) => void {
  let resolve!: (outcome: PendingCreatedTabOutcome) => void
  const settled = new Promise<PendingCreatedTabOutcome>((res) => {
    resolve = res
  })
  const entry: PendingCreatedTab = { worktreeId, tabId, settled }
  remember(pendingCreatedTabs, tabId, entry)
  let done = false
  return (outcome, immediate = false) => {
    if (done) {
      return
    }
    done = true
    resolve(outcome)
    if (immediate) {
      if (pendingCreatedTabs.get(tabId) === entry) {
        pendingCreatedTabs.delete(tabId)
      }
      return
    }
    // Remove after queued flush microtasks so the tab is already in the store when the entry clears.
    void settled.then(() => {
      if (pendingCreatedTabs.get(tabId) === entry) {
        pendingCreatedTabs.delete(tabId)
      }
    })
  }
}

export function pendingCreatedTab(tabId: string): PendingCreatedTab | undefined {
  return pendingCreatedTabs.get(tabId)
}

/**
 * A tab drag whose pointerup cleanup waits for main's answering frame so the drag-end state change
 * and frame move commit together in one store write and one React commit.
 */
export type HeldDragEnd = {
  worktreeId: string
  snapshot: TabDragActivationSnapshot | null
  previewSelectionKey: string
  matches: (layout: PublishedWorkspaceLayout | undefined) => boolean
  resolve: () => void
  onSelectionSuperseded?: () => void
}

const heldDragEnds = new Set<HeldDragEnd>()

export function holdDragEndForFrame(held: HeldDragEnd): () => void {
  heldDragEnds.add(held)
  return () => {
    heldDragEnds.delete(held)
  }
}

/** Claims every held drag-end whose workspace changed in this flush and whose move is now in `cache`. */
export function takeMatchingHeldDragEnds(
  changed: readonly string[],
  cache: Readonly<Record<string, PublishedWorkspaceLayout | undefined>>
): HeldDragEnd[] {
  if (heldDragEnds.size === 0 || changed.length === 0) {
    return []
  }
  const changedSet = changed.length === 1 ? null : new Set(changed)
  const singleChanged = changed.length === 1 ? changed[0] : null
  const taken: HeldDragEnd[] = []
  for (const held of heldDragEnds) {
    const inChanged = changedSet
      ? changedSet.has(held.worktreeId)
      : held.worktreeId === singleChanged
    if (inChanged && held.matches(cache[held.worktreeId])) {
      heldDragEnds.delete(held)
      taken.push(held)
    }
  }
  return taken
}

export function hasHeldDragEnds(): boolean {
  return heldDragEnds.size > 0
}
