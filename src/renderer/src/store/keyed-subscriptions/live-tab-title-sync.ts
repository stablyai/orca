import { changedRecordKeys } from './keyed-entity-store'
import type { AppState } from '../types'
import type { LiveTabTitleStore } from './live-tab-title-store'

type TitleTransitionState = Pick<
  AppState,
  'runtimePaneTitlesByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'
>

/**
 * Drop overrides for tabs removed or explicitly overwritten by a Zustand state transition and
 * wake keyed subscribers for those changed keys without discarding untouched workspaces' overrides.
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
    for (const worktreeId of changedRecordKeys(previous.tabsByWorktree, next.tabsByWorktree)) {
      const prevTabs = previous.tabsByWorktree[worktreeId] ?? []
      const nextTabs = next.tabsByWorktree[worktreeId] ?? []
      const prevById = new Map(prevTabs.map((tab) => [tab.id, tab]))
      const nextById = new Map(nextTabs.map((tab) => [tab.id, tab]))
      for (const prevTab of prevTabs) {
        const nextTab = nextById.get(prevTab.id)
        if (!nextTab) {
          if (store.terminalTitles.has(prevTab.id)) {
            terminalDeletes.push([prevTab.id, undefined])
          } else {
            terminalNotifyOnly.add(prevTab.id)
          }
          if (
            store.paneTitles.has(prevTab.id) &&
            !Object.hasOwn(next.runtimePaneTitlesByTabId, prevTab.id)
          ) {
            paneDeletes.push([prevTab.id, undefined])
          }
        } else if (nextTab.title !== prevTab.title) {
          if (store.terminalTitles.has(prevTab.id)) {
            terminalDeletes.push([prevTab.id, undefined])
          } else {
            terminalNotifyOnly.add(prevTab.id)
          }
        }
      }
      for (const nextTab of nextTabs) {
        if (!prevById.has(nextTab.id)) {
          if (store.terminalTitles.has(nextTab.id)) {
            terminalDeletes.push([nextTab.id, undefined])
          } else {
            terminalNotifyOnly.add(nextTab.id)
          }
        }
      }
    }
  }

  if (next.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
    for (const worktreeId of changedRecordKeys(
      previous.unifiedTabsByWorktree,
      next.unifiedTabsByWorktree
    )) {
      const prevTabs = previous.unifiedTabsByWorktree[worktreeId] ?? []
      const nextTabs = next.unifiedTabsByWorktree[worktreeId] ?? []
      const prevById = new Map(prevTabs.map((tab) => [tab.id, tab]))
      const nextById = new Map(nextTabs.map((tab) => [tab.id, tab]))
      for (const prevTab of prevTabs) {
        const nextTab = nextById.get(prevTab.id)
        if (!nextTab || nextTab.label !== prevTab.label) {
          if (store.tabLabels.has(prevTab.id)) {
            labelDeletes.push([prevTab.id, undefined])
          } else {
            labelNotifyOnly.add(prevTab.id)
          }
        }
      }
      for (const nextTab of nextTabs) {
        if (!prevById.has(nextTab.id)) {
          if (store.tabLabels.has(nextTab.id)) {
            labelDeletes.push([nextTab.id, undefined])
          } else {
            labelNotifyOnly.add(nextTab.id)
          }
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
