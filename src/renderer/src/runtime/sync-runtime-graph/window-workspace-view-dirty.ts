import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { MobileSessionPublicationInputs } from './types'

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

const unresolvedLaunchDraftsBySource = new WeakMap<
  NonNullable<AppState['nativeChatLaunchDraftByTabId']>,
  boolean
>()

function hasAnyUnresolvedLaunchDraft(drafts: AppState['nativeChatLaunchDraftByTabId']): boolean {
  if (!drafts) {
    return false
  }
  const cached = unresolvedLaunchDraftsBySource.get(drafts)
  if (cached !== undefined) {
    return cached
  }
  let unresolved = false
  for (const key in drafts) {
    if (Object.hasOwn(drafts, key)) {
      const draft = drafts[key]
      if (draft && !draft.resolved) {
        unresolved = true
        break
      }
    }
  }
  unresolvedLaunchDraftsBySource.set(drafts, unresolved)
  return unresolved
}

export function hasLaunchDraft(state: AppState, worktreeId: string): boolean {
  const drafts = state.nativeChatLaunchDraftByTabId
  if (!hasAnyUnresolvedLaunchDraft(drafts)) {
    return false
  }
  return (state.tabsByWorktree[worktreeId] ?? []).some((tab) => {
    const draft = drafts?.[tab.id]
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
    addChangedWorkspaceKeys(
      prevState.activeGroupIdByWorktree,
      state.activeGroupIdByWorktree,
      dirty
    ) &&
    addChangedWorkspaceKeys(
      prevPublication.browserTabsByWorktree,
      publication.browserTabsByWorktree,
      dirty
    )
  if (!workspacesAddressed) {
    return null
  }
  if (
    state.openFiles !== prevState.openFiles ||
    publication.editorDraftVersionByFileId !== prevPublication.editorDraftVersionByFileId
  ) {
    for (const worktreeId of prevPublication.openFileIndexes.idsByWorktree.keys()) {
      dirty.add(worktreeId)
    }
    for (const worktreeId of publication.openFileIndexes.idsByWorktree.keys()) {
      dirty.add(worktreeId)
    }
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
