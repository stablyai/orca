import type { AppState } from '@/store/types'
import { applyPendingBrowserActivity } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-browser-activity'

export type FramesStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState, previous: AppState) => void) => () => void
}

/** `store` for the frame sync alone, telling its writes from the user's. */
export function createServerFramesStore(
  store: FramesStore,
  environmentId: string,
  gated: () => ReadonlySet<string>
): FramesStore & { isApplying: () => boolean } {
  let applying = false
  return {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(listener),
    isApplying: () => applying,
    setState: (patch) => {
      const previous = applying
      applying = true
      try {
        store.setState(patch)
        if (patch.browserPagesByWorkspace || patch.browserTabsByWorktree) {
          applyPendingBrowserActivity(store.getState(), environmentId, gated())
        }
      } finally {
        applying = previous
      }
    }
  }
}
