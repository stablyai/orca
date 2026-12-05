import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WindowWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import { isRendererLayoutCacheOracleEnabled } from '../workspace-layout/testing/renderer-open-files-oracle-harness'
import { verifyMemoizedView } from '../workspace-layout/testing/renderer-memo-oracles'
import { getMobileSessionWorktreeIds, graphState } from './graph-state'
import { mainListsWorkspaceTerminals } from './main-owned-terminal-list'
import type { MobileSessionPublicationInputs } from './types'

export type MemoizedView = {
  /** Whether main lists the workspace's terminals, as of the memo's owner sources. */
  listed: boolean
  /** What the view reads; null for a view this memo does not keep (browsers, launch drafts). */
  inputs: readonly unknown[] | null
  shown: { view: WindowWorkspaceView; json: string } | null
}

export type ViewMemo = {
  ownerSources: readonly unknown[]
  sources: readonly unknown[] | null
  state: AppState | null
  publication: MobileSessionPublicationInputs | null
  ambiguousTerminalTabIds: ReadonlySet<string> | null
  byWorkspace: Map<string, MemoizedView>
}

export type WindowViewReport = {
  views: Record<string, WindowWorkspaceView>
  sent?: Map<string, string>
  sentDelta?: Map<string, string | null>
  memoDelta?: Map<string, MemoizedView | null>
  ownerSources: readonly unknown[]
  sources: readonly unknown[]
  state: AppState
  publication: MobileSessionPublicationInputs
  ambiguousTerminalTabIds: ReadonlySet<string>
}

export type WindowViewBuilder = (
  state: AppState,
  worktreeId: string,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>
) => WindowWorkspaceView

export const sameSources = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((source, at) => source === b[at])

const sameStringSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false
    }
  }
  return true
}

function addChangedWorkspaceKeys(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
  dirty: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  const changes = before && after ? readRecordChanges(after, before) : undefined
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const key of changes.keys) {
    dirty.add(key)
  }
  return true
}

function addChangedTabOwners(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
  prevTabsByWorktree: AppState['tabsByWorktree'],
  tabsByWorktree: AppState['tabsByWorktree'],
  dirty: Set<string>
): boolean {
  if (before === after) {
    return true
  }
  const changes = before && after ? readRecordChanges(after, before) : undefined
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const tabId of changes.keys) {
    for (const worktreeId of getTerminalTabOwnerWorktreeIds(prevTabsByWorktree, tabId)) {
      dirty.add(worktreeId)
    }
    for (const worktreeId of getTerminalTabOwnerWorktreeIds(tabsByWorktree, tabId)) {
      dirty.add(worktreeId)
    }
  }
  return true
}

function hasMobileSurface(
  state: AppState,
  publication: MobileSessionPublicationInputs,
  worktreeId: string
): boolean {
  return (
    Object.hasOwn(state.tabsByWorktree, worktreeId) ||
    Object.hasOwn(state.groupsByWorktree, worktreeId) ||
    Object.hasOwn(state.unifiedTabsByWorktree, worktreeId) ||
    Object.hasOwn(publication.browserTabsByWorktree, worktreeId) ||
    publication.openFileIndexes.idsByWorktree.has(worktreeId)
  )
}

export function hasLaunchDraft(state: AppState, worktreeId: string): boolean {
  const drafts = state.nativeChatLaunchDraftByTabId ?? {}
  return (state.tabsByWorktree[worktreeId] ?? []).some((tab) => {
    const draft = drafts[tab.id]
    return !!draft && !draft.resolved
  })
}

/** Dirty workspace keys when only addressed workspace/tab maps changed; null falls back to full scan. */
export function addressedDirtyViewWorkspaces(
  prevState: AppState,
  prevPublication: MobileSessionPublicationInputs,
  prevAmbiguous: ReadonlySet<string>,
  state: AppState,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>
): Set<string> | null {
  if (
    state.openFiles !== prevState.openFiles ||
    publication.editorDraftVersionByFileId !== prevPublication.editorDraftVersionByFileId ||
    publication.browserTabsByWorktree !== prevPublication.browserTabsByWorktree ||
    state.browserPagesByWorkspace !== prevState.browserPagesByWorkspace ||
    state.browserCertificateFailuresByPageId !== prevState.browserCertificateFailuresByPageId ||
    !sameStringSet(prevAmbiguous, ambiguousTerminalTabIds)
  ) {
    return null
  }
  const dirty = new Set<string>()
  const workspacesAddressed =
    addChangedWorkspaceKeys(prevState.groupsByWorktree, state.groupsByWorktree, dirty) &&
    addChangedWorkspaceKeys(prevState.tabsByWorktree, state.tabsByWorktree, dirty) &&
    addChangedWorkspaceKeys(prevState.unifiedTabsByWorktree, state.unifiedTabsByWorktree, dirty) &&
    addChangedWorkspaceKeys(prevState.activeGroupIdByWorktree, state.activeGroupIdByWorktree, dirty)
  if (!workspacesAddressed) {
    return null
  }
  const tabsAddressed =
    addChangedTabOwners(
      prevState.terminalLayoutsByTabId,
      state.terminalLayoutsByTabId,
      prevState.tabsByWorktree,
      state.tabsByWorktree,
      dirty
    ) &&
    addChangedTabOwners(
      prevState.nativeChatLaunchDraftByTabId,
      state.nativeChatLaunchDraftByTabId,
      prevState.tabsByWorktree,
      state.tabsByWorktree,
      dirty
    )
  return tabsAddressed ? dirty : null
}

/** Every record a plain view (no browsers, no launch draft) reads for this workspace. */
function viewInputs(
  state: AppState,
  worktreeId: string,
  publication: MobileSessionPublicationInputs
): unknown[] | null {
  if (
    (publication.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0 ||
    hasLaunchDraft(state, worktreeId)
  ) {
    return null
  }
  const tabs = state.tabsByWorktree[worktreeId]
  const inputs: unknown[] = [
    state.groupsByWorktree[worktreeId],
    tabs,
    state.activeGroupIdByWorktree[worktreeId]
  ]
  for (const tab of tabs ?? []) {
    inputs.push(state.terminalLayoutsByTabId[tab.id])
  }
  for (const file of publication.openFileIndexes.byWorktreeAndId.get(worktreeId)?.values() ?? []) {
    inputs.push(file, publication.editorDraftVersionByFileId.get(file.id))
  }
  return inputs
}

export function evaluateWorkspaceView(
  state: AppState,
  worktreeId: string,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>,
  ownersSame: boolean,
  previous: MemoizedView | undefined,
  buildView: WindowViewBuilder
): MemoizedView {
  const listed =
    ownersSame && previous ? previous.listed : mainListsWorkspaceTerminals(state, worktreeId)
  if (!listed) {
    return { listed, inputs: null, shown: null }
  }
  const inputs = viewInputs(state, worktreeId, publication)
  const build = () => buildView(state, worktreeId, publication, ambiguousTerminalTabIds)
  let shown: { view: WindowWorkspaceView; json: string }
  if (inputs && previous?.shown && previous.inputs && sameSources(previous.inputs, inputs)) {
    shown = previous.shown
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyMemoizedView(worktreeId, shown.json, build)
    }
  } else {
    const view = build()
    shown = { view, json: JSON.stringify(view) }
  }
  return { listed, inputs, shown }
}

/** Rebuild views only for dirty workspaces and check against full scan when the oracle is active. */
export function evaluateDirtyWindowViews(
  dirty: ReadonlySet<string>,
  viewMemo: ViewMemo,
  state: AppState,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>,
  ownerSources: readonly unknown[],
  sources: readonly unknown[],
  buildView: WindowViewBuilder,
  activeOwnerDirty?: ReadonlySet<string>
): WindowViewReport {
  const views: Record<string, WindowWorkspaceView> = {}
  const sentDelta = new Map<string, string | null>()
  const memoDelta = new Map<string, MemoizedView | null>()
  for (const worktreeId of dirty) {
    if (!hasMobileSurface(state, publication, worktreeId)) {
      memoDelta.set(worktreeId, null)
      if (graphState.publishedWindowViews.has(worktreeId)) {
        sentDelta.set(worktreeId, null)
      }
      continue
    }
    const entry = evaluateWorkspaceView(
      state,
      worktreeId,
      publication,
      ambiguousTerminalTabIds,
      !activeOwnerDirty?.has(worktreeId),
      viewMemo.byWorkspace.get(worktreeId),
      buildView
    )
    memoDelta.set(worktreeId, entry)
    if (!entry.shown) {
      if (graphState.publishedWindowViews.has(worktreeId)) {
        sentDelta.set(worktreeId, null)
      }
      continue
    }
    if (graphState.publishedWindowViews.get(worktreeId) !== entry.shown.json) {
      views[worktreeId] = entry.shown.view
      sentDelta.set(worktreeId, entry.shown.json)
    }
  }
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isRendererLayoutCacheOracleEnabled() &&
    viewMemo.byWorkspace.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    const sortedEntries = (record: Record<string, WindowWorkspaceView>) =>
      Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    verifyMemoizedView('incremental-window-views', JSON.stringify(sortedEntries(views)), () => {
      const expected: Record<string, WindowWorkspaceView> = {}
      for (const worktreeId of getMobileSessionWorktreeIds(
        state,
        publication.browserTabsByWorktree
      )) {
        if (!mainListsWorkspaceTerminals(state, worktreeId)) {
          continue
        }
        const view = buildView(state, worktreeId, publication, ambiguousTerminalTabIds)
        const json = JSON.stringify(view)
        if (graphState.publishedWindowViews.get(worktreeId) !== json) {
          expected[worktreeId] = view
        }
      }
      return sortedEntries(expected)
    })
  }
  return {
    views,
    sentDelta,
    memoDelta,
    ownerSources,
    sources,
    state,
    publication,
    ambiguousTerminalTabIds
  }
}
