// Track locally held frame-drawn workspaces and their shown terminal panes.

import type { AppState } from '@/store/types'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isTabWindow,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pairedServerMirrors } from './paired-server-workspace'

type HeldWorkspacesStore = {
  getState: () => AppState
  subscribe: (listener: (state: AppState) => void) => () => void
}

// Local workspaces that arrived via an ownership transfer draw immediately on return instead of waiting for a click.
const ownershipArrivedKeys = new Set<string>()

/** A tab moved into an unopened workspace shows it awake at once: the next frame draws it. */
export function drawWorkspaceFromNextFrame(ref: WindowWorkspaceRef): void {
  if (
    ref.hostId === LOCAL_EXECUTION_HOST_ID &&
    isWorkspaceOwnedByThisWindow(ref.workspaceKey, ref.hostId)
  ) {
    ownershipArrivedKeys.add(ref.workspaceKey)
  }
}

export function clearOwnershipArrivedWorkspaces(keys: Iterable<string>): void {
  for (const key of keys) {
    ownershipArrivedKeys.delete(key)
  }
}

export function diffWindowOwnershipArrivals(
  previous: WindowOwnershipSnapshot,
  next: WindowOwnershipSnapshot,
  thisKey: string,
  hostFilter?: (hostId: ExecutionHostId) => boolean
): { readonly arrived: string[]; readonly departed: string[] } {
  const arrived: string[] = []
  const departed: string[] = []
  const touched = new Set<string>([
    ...Object.keys(previous.ownerByWorkspace),
    ...Object.keys(next.ownerByWorkspace)
  ])
  for (const wsIdentity of touched) {
    const prevOwner = previous.ownerByWorkspace[wsIdentity] ?? MAIN_WINDOW_KEY
    const nextOwner = next.ownerByWorkspace[wsIdentity] ?? MAIN_WINDOW_KEY
    if (prevOwner === nextOwner) {
      continue
    }
    const ref = workspaceRefForRenderer(wsIdentity)
    if (hostFilter && !hostFilter(ref.hostId)) {
      continue
    }
    if (nextOwner === thisKey) {
      arrived.push(ref.workspaceKey)
    } else if (prevOwner === thisKey) {
      departed.push(ref.workspaceKey)
    }
  }
  return { arrived, departed }
}

/** Which workspaces frames draw: ones the window holds (or just received via ownership, or active in a tab window) that no paired server mirrors. */
export function framesDrawWorkspace(state: AppState): (key: string) => boolean {
  const mirrored = pairedServerMirrors(state)
  return (key) =>
    (key in state.groupsByWorktree ||
      key in state.unifiedTabsByWorktree ||
      ownershipArrivedKeys.has(key) ||
      (state.activeWorktreeId === key && isTabWindow())) &&
    !mirrored(key)
}

/** Notify first visits to main-only workspaces and ownership returns; no later frame is guaranteed to trigger drawing. */
export function onWorkspaceStartsDrawing(
  store: HeldWorkspacesStore,
  draws: (state: AppState) => (key: string) => boolean,
  unshown: () => string[],
  onDrawn: () => void
): () => void {
  const trackOwnershipArrivals = draws === framesDrawWorkspace
  let held = store.getState()
  const stopStore = store.subscribe((state) => {
    if (
      state.groupsByWorktree === held.groupsByWorktree &&
      state.unifiedTabsByWorktree === held.unifiedTabsByWorktree &&
      (!isTabWindow() || state.activeWorktreeId === held.activeWorktreeId)
    ) {
      return
    }
    held = state
    if (trackOwnershipArrivals && ownershipArrivedKeys.size > 0) {
      for (const key of ownershipArrivedKeys) {
        if (key in state.groupsByWorktree || key in state.unifiedTabsByWorktree) {
          ownershipArrivedKeys.delete(key)
        }
      }
    }
    if (unshown().some(draws(state))) {
      onDrawn()
    }
  })

  if (!trackOwnershipArrivals) {
    return stopStore
  }

  let prevSnapshot = getWindowOwnershipSnapshot()
  const stopOwnership = subscribeWindowOwnershipSnapshot(() => {
    const nextSnapshot = getWindowOwnershipSnapshot()
    if (nextSnapshot === prevSnapshot) {
      return
    }
    const { arrived, departed } = diffWindowOwnershipArrivals(
      prevSnapshot,
      nextSnapshot,
      currentWindowKey(),
      (hostId) => hostId === LOCAL_EXECUTION_HOST_ID
    )
    prevSnapshot = nextSnapshot
    if (departed.length > 0) {
      clearOwnershipArrivedWorkspaces(departed)
    }
    for (const key of arrived) {
      ownershipArrivedKeys.add(key)
    }
    if (arrived.length > 0 && unshown().some(draws(store.getState()))) {
      onDrawn()
    }
  })

  return () => {
    stopStore()
    stopOwnership()
  }
}

/** Whether a frame shows this terminal in this pane. An unbound pane does not count. */
export function layoutHoldsBoundPane(
  layout: PublishedWorkspaceLayout | undefined,
  { tabId, leafId, ptyId }: { tabId: string; leafId: string; ptyId: string }
): boolean {
  return (
    layout?.tabs.some(
      (tab) =>
        tab.entityId === tabId &&
        (tab.terminal?.panes.some((pane) => pane.leafId === leafId && pane.ptyId === ptyId) ??
          false)
    ) ?? false
  )
}
