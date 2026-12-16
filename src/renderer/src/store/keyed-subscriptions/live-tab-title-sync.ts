import { changedRecordKeys } from './keyed-entity-store'
import type { AppState } from '../types'
import type { LiveTabTitleStore } from './live-tab-title-store'

type TitleTransitionState = Pick<
  AppState,
  'runtimePaneTitlesByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'
>

/**
 * Drop overrides for tabs removed or explicitly overwritten by a Zustand state transition and
 * wake keyed subscribers for those changed keys without discarding untouched workspaces' overrides
 * or tabs moved across worktrees (e.g. worktree renames) with unchanged baseline titles/labels.
 */
export function syncLiveTabTitlesFromStateTransition(
  store: LiveTabTitleStore,
  previous: TitleTransitionState,
  next: TitleTransitionState
): void {
  const paneDeletes: [string, undefined][] = []
  const paneNotifyOnly = new Set<string>()
  const terminalDeletes: [string, undefined][] = []
  const terminalNotifyOnly = new Set<string>()
  const labelDeletes: [string, undefined][] = []
  const labelNotifyOnly = new Set<string>()

  if (next.runtimePaneTitlesByTabId !== previous.runtimePaneTitlesByTabId) {
    for (const tabId of changedRecordKeys(
      previous.runtimePaneTitlesByTabId,
      next.runtimePaneTitlesByTabId
    )) {
      if (store.paneTitles.has(tabId)) {
        paneDeletes.push([tabId, undefined])
      } else if (
        next.runtimePaneTitlesByTabId[tabId] !== previous.runtimePaneTitlesByTabId[tabId]
      ) {
        paneNotifyOnly.add(tabId)
      }
    }
  }

  if (next.tabsByWorktree !== previous.tabsByWorktree) {
    const changedWorktrees = changedRecordKeys(previous.tabsByWorktree, next.tabsByWorktree)
    const prevById = new Map<string, { title: string }>()
    const nextById = new Map<string, { title: string }>()
    for (const worktreeId of changedWorktrees) {
      for (const tab of previous.tabsByWorktree[worktreeId] ?? []) {
        prevById.set(tab.id, tab)
      }
      for (const tab of next.tabsByWorktree[worktreeId] ?? []) {
        nextById.set(tab.id, tab)
      }
    }
    for (const [tabId, prevTab] of prevById) {
      const nextTab = nextById.get(tabId)
      if (!nextTab) {
        if (store.terminalTitles.has(tabId)) {
          terminalDeletes.push([tabId, undefined])
        } else {
          terminalNotifyOnly.add(tabId)
        }
        if (store.paneTitles.has(tabId) && !Object.hasOwn(next.runtimePaneTitlesByTabId, tabId)) {
          paneDeletes.push([tabId, undefined])
        }
      } else if (nextTab.title !== prevTab.title) {
        if (store.terminalTitles.has(tabId)) {
          terminalDeletes.push([tabId, undefined])
        } else {
          terminalNotifyOnly.add(tabId)
        }
      }
    }
    for (const tabId of nextById.keys()) {
      if (!prevById.has(tabId)) {
        if (store.terminalTitles.has(tabId)) {
          terminalDeletes.push([tabId, undefined])
        } else {
          terminalNotifyOnly.add(tabId)
        }
      }
    }
  }

  if (next.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
    const changedWorktrees = changedRecordKeys(
      previous.unifiedTabsByWorktree,
      next.unifiedTabsByWorktree
    )
    const prevById = new Map<string, { label: string }>()
    const nextById = new Map<string, { label: string }>()
    for (const worktreeId of changedWorktrees) {
      for (const tab of previous.unifiedTabsByWorktree[worktreeId] ?? []) {
        prevById.set(tab.id, tab)
      }
      for (const tab of next.unifiedTabsByWorktree[worktreeId] ?? []) {
        nextById.set(tab.id, tab)
      }
    }
    for (const [tabId, prevTab] of prevById) {
      const nextTab = nextById.get(tabId)
      if (!nextTab || nextTab.label !== prevTab.label) {
        if (store.tabLabels.has(tabId)) {
          labelDeletes.push([tabId, undefined])
        } else {
          labelNotifyOnly.add(tabId)
        }
      }
    }
    for (const tabId of nextById.keys()) {
      if (!prevById.has(tabId)) {
        if (store.tabLabels.has(tabId)) {
          labelDeletes.push([tabId, undefined])
        } else {
          labelNotifyOnly.add(tabId)
        }
      }
    }
  }

  store.finishStateTransitionSync({
    paneDeletes,
    paneNotifyOnly,
    terminalDeletes,
    terminalNotifyOnly,
    labelDeletes,
    labelNotifyOnly
  })
}
