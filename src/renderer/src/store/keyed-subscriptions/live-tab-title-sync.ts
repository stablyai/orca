import { readRecordChanges } from '../record-transitions/keyed-record-change-reads'
import type { AppState } from '../types'
import type { LiveTabTitleStore } from './live-tab-title-store'

type TitleTransitionState = Pick<
  AppState,
  'runtimePaneTitlesByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'
>

/**
 * Drop overrides for tabs removed or explicitly overwritten by a Zustand state transition and
 * wake keyed subscribers for those changed keys so external/hydration/test writes always propagate.
 */
export function syncLiveTabTitlesFromStateTransition(
  store: LiveTabTitleStore,
  previous: TitleTransitionState,
  next: TitleTransitionState
): void {
  const paneDeletes: [string, undefined][] = []
  const paneNotifyOnly = new Set<string>()
  let paneWholesale = false
  const terminalDeletes: [string, undefined][] = []
  const terminalNotifyOnly = new Set<string>()
  let terminalWholesale = false
  const labelDeletes: [string, undefined][] = []
  const labelNotifyOnly = new Set<string>()
  let labelWholesale = false
  const affectedWorktrees = new Set<string>()

  if (next.runtimePaneTitlesByTabId !== previous.runtimePaneTitlesByTabId) {
    const changes = readRecordChanges(
      next.runtimePaneTitlesByTabId,
      previous.runtimePaneTitlesByTabId
    )
    if (changes?.kind === 'addressed') {
      for (const tabId of changes.keys) {
        if (store.paneTitles.has(tabId)) {
          paneDeletes.push([tabId, undefined])
        } else if (
          next.runtimePaneTitlesByTabId[tabId] !== previous.runtimePaneTitlesByTabId[tabId]
        ) {
          paneNotifyOnly.add(tabId)
        }
      }
    } else if (changes !== null) {
      for (const tabId of store.paneTitles.keys()) {
        paneDeletes.push([tabId, undefined])
      }
      paneWholesale = true
    }
  }

  if (next.tabsByWorktree !== previous.tabsByWorktree) {
    const changes = readRecordChanges(next.tabsByWorktree, previous.tabsByWorktree)
    if (changes?.kind === 'addressed') {
      for (const worktreeId of changes.keys) {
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
            affectedWorktrees.add(worktreeId)
          } else if (nextTab.title !== prevTab.title) {
            if (store.terminalTitles.has(prevTab.id)) {
              terminalDeletes.push([prevTab.id, undefined])
            } else {
              terminalNotifyOnly.add(prevTab.id)
            }
            affectedWorktrees.add(worktreeId)
          }
        }
        for (const nextTab of nextTabs) {
          if (!prevById.has(nextTab.id)) {
            if (store.terminalTitles.has(nextTab.id)) {
              terminalDeletes.push([nextTab.id, undefined])
            } else {
              terminalNotifyOnly.add(nextTab.id)
            }
            affectedWorktrees.add(worktreeId)
          }
        }
      }
    } else if (changes !== null) {
      for (const tabId of store.terminalTitles.keys()) {
        terminalDeletes.push([tabId, undefined])
      }
      terminalWholesale = true
    }
  }

  if (next.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
    const changes = readRecordChanges(next.unifiedTabsByWorktree, previous.unifiedTabsByWorktree)
    if (changes?.kind === 'addressed') {
      for (const worktreeId of changes.keys) {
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
            affectedWorktrees.add(worktreeId)
          }
        }
        for (const nextTab of nextTabs) {
          if (!prevById.has(nextTab.id)) {
            if (store.tabLabels.has(nextTab.id)) {
              labelDeletes.push([nextTab.id, undefined])
            } else {
              labelNotifyOnly.add(nextTab.id)
            }
            affectedWorktrees.add(worktreeId)
          }
        }
      }
    } else if (changes !== null) {
      for (const tabId of store.tabLabels.keys()) {
        labelDeletes.push([tabId, undefined])
      }
      labelWholesale = true
    }
  }

  store.finishStateTransitionSync({
    paneDeletes,
    paneNotifyOnly,
    paneWholesale,
    terminalDeletes,
    terminalNotifyOnly,
    terminalWholesale,
    labelDeletes,
    labelNotifyOnly,
    labelWholesale,
    affectedWorktrees
  })
}
