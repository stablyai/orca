import type { StoreObserverHost } from '../../store-observer-installers'

const listeners = new Set<() => void>()

export function subscribeToWorktreeDetails(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function installWorktreeDetailsObserver(store: StoreObserverHost): void {
  const onChange: Parameters<StoreObserverHost['subscribe']>[0] = (next, previous) => {
    if (next.botSidebarView.showWorktreeDetails !== previous.botSidebarView.showWorktreeDetails) {
      for (const listener of listeners) {
        listener()
      }
    }
  }
  // Share one subscription across all worker lists, including on older stores without keyed reads.
  if ('subscribeKeys' in store && typeof store.subscribeKeys === 'function') {
    store.subscribeKeys(['botSidebarView'], onChange)
  } else {
    store.subscribe(onChange)
  }
}
