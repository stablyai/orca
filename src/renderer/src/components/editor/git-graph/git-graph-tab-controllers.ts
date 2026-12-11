import { createStore, type StoreApi } from 'zustand/vanilla'
import { GitGraphHistoryController } from './git-graph-history-controller'
import type { GitGraphLayout } from './git-graph-columns'
import {
  GIT_GRAPH_LAYOUT_STORAGE_KEY,
  readGitGraphLayout,
  writeGitGraphLayout
} from './git-graph-layout-storage'

const controllers = new Map<string, GitGraphHistoryController>()
let layoutStore: StoreApi<GitGraphLayout> | undefined
let storageListenerAttached = false

function isSameGitGraphLayout(a: GitGraphLayout, b: GitGraphLayout): boolean {
  return (
    a.refs === b.refs &&
    a.graph === b.graph &&
    a.message === b.message &&
    a.author === b.author &&
    a.date === b.date &&
    a.details === b.details
  )
}

export function gitGraphHistoryForTab(worktreeId: string): GitGraphHistoryController {
  const id = `${worktreeId}::git-graph`
  let controller = controllers.get(id)
  if (!controller) {
    controller = new GitGraphHistoryController(worktreeId)
    controllers.set(id, controller)
  }
  return controller
}

export function disposeGitGraphHistory(tabId: string): void {
  controllers.get(tabId)?.dispose()
  controllers.delete(tabId)
}

export function setGitGraphViewport(
  controller: GitGraphHistoryController,
  field: 'scrollOffset',
  value: number
): void {
  controller[field] = value
}

export function getGitGraphViewport(
  controller: GitGraphHistoryController,
  field: 'scrollOffset'
): number {
  return controller[field]
}

function isMatchingLayoutStorageEvent(event: StorageEvent): boolean {
  if (event.key !== null && event.key !== GIT_GRAPH_LAYOUT_STORAGE_KEY) {
    return false
  }
  try {
    if (event.storageArea && event.storageArea !== window.localStorage) {
      return false
    }
  } catch {
    return false
  }
  return true
}

function attachLayoutStorageListener(store: StoreApi<GitGraphLayout>): void {
  if (storageListenerAttached || typeof window === 'undefined') {
    return
  }
  storageListenerAttached = true
  window.addEventListener('storage', (event) => {
    if (!isMatchingLayoutStorageEvent(event)) {
      return
    }
    const next = readGitGraphLayout()
    if (!isSameGitGraphLayout(store.getState(), next)) {
      store.setState(next, true)
    }
  })
}

export function getGitGraphLayoutStore(): StoreApi<GitGraphLayout> {
  if (!layoutStore) {
    layoutStore = createStore<GitGraphLayout>(() => readGitGraphLayout())
    attachLayoutStorageListener(layoutStore)
  }
  return layoutStore
}

export function getGitGraphLayout(): GitGraphLayout {
  return getGitGraphLayoutStore().getState()
}

export function setGitGraphLayout(layout: GitGraphLayout): void {
  const store = getGitGraphLayoutStore()
  if (isSameGitGraphLayout(store.getState(), layout)) {
    return
  }
  store.setState(layout, true)
  writeGitGraphLayout(layout)
}
