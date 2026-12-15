import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import {
  readSharedBotPendingOpen,
  subscribeSharedBotPendingOpen
} from '@/lib/shared-bot-pending-open'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { AppState } from '@/store/types'

export const PLUGIN_PANEL_SHOW_WAIT_MS = 1_000

/** Every store field the wait reads, for a key-scoped subscription. */
export const PLUGIN_PANEL_SHOWN_KEYS = [
  'activeView',
  'activeWorktreeId',
  'rightSidebarOpen',
  'rightSidebarTab',
  'rightSidebarEffectiveTab',
  'activePendingCreationId',
  'pendingWorktreeCreations'
] as const satisfies readonly (keyof AppState)[]

type PluginPanelVisibilityState = Pick<
  AppState,
  'activeView' | 'activeWorktreeId' | 'rightSidebarOpen' | 'rightSidebarTab'
> &
  Partial<
    Pick<
      AppState,
      'rightSidebarEffectiveTab' | 'activePendingCreationId' | 'pendingWorktreeCreations'
    >
  >

function isWorktreeCreationBlocking(
  state: Pick<AppState, 'activeView'> &
    Partial<Pick<AppState, 'activePendingCreationId' | 'pendingWorktreeCreations'>>
): boolean {
  const activePendingCreationId = state.activePendingCreationId ?? null
  const pendingWorktreeCreations = state.pendingWorktreeCreations
  if (!activePendingCreationId || !pendingWorktreeCreations) {
    return false
  }
  return selectWorktreeCreationSurfaceShown({
    activeView: state.activeView,
    activePendingCreationId,
    pendingWorktreeCreations
  })
}

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: PluginPanelVisibilityState,
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  if (isWorktreeCreationBlocking(state)) {
    return 'a workspace is still being created'
  }
  if (readSharedBotPendingOpen() !== null) {
    return 'a shared agent is still connecting'
  }
  const shownTab = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  return shownTab === tabKey ? null : 'the right sidebar shows another tab'
}

type PluginPanelShownStore = {
  getState: () => AppState
  subscribe: (listener: (state: AppState) => void) => () => void
}

/** Waits until the mounted right sidebar actually renders `tabKey`, or ends early on timeout/switch/unmount/abort. */
export function waitForPluginPanelShown(options: {
  store: PluginPanelShownStore
  tabKey: string
  initialWorktreeId: string
  isSuperseded: () => boolean
  signal?: AbortSignal
}): Promise<boolean> {
  const { store, tabKey, initialWorktreeId, isSuperseded, signal } = options
  const isShown = (state: AppState): boolean =>
    canShowRightSidebarForView(state.activeView) &&
    state.activeWorktreeId === initialWorktreeId &&
    state.rightSidebarOpen &&
    state.rightSidebarTab === tabKey &&
    !isWorktreeCreationBlocking(state) &&
    readSharedBotPendingOpen() === null &&
    state.rightSidebarEffectiveTab === tabKey

  const isInterrupted = (state: AppState, sawEffectiveTab: boolean): boolean =>
    isSuperseded() ||
    !canShowRightSidebarForView(state.activeView) ||
    state.activeWorktreeId !== initialWorktreeId ||
    !state.rightSidebarOpen ||
    state.rightSidebarTab !== tabKey ||
    (sawEffectiveTab && state.rightSidebarEffectiveTab === null)

  return new Promise((resolve) => {
    let done = false
    let pendingBotCheckQueued = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribeStore = (): void => {}
    let unsubscribePendingBot = (): void => {}
    const onAbort = (): void => finish(false)

    const finish = (shown: boolean): void => {
      if (done) {
        return
      }
      done = true
      try {
        clearTimeout(timer)
        unsubscribeStore()
        unsubscribePendingBot()
        signal?.removeEventListener('abort', onAbort)
      } finally {
        resolve(shown)
      }
    }

    if (signal?.aborted) {
      finish(false)
      return
    }

    const current = store.getState()
    let sawEffectiveTab = current.rightSidebarEffectiveTab !== null
    if (isShown(current)) {
      finish(true)
      return
    }
    if (isInterrupted(current, sawEffectiveTab)) {
      finish(false)
      return
    }

    const evaluate = (next: AppState): void => {
      if (next.rightSidebarEffectiveTab !== null) {
        sawEffectiveTab = true
      }
      if (isShown(next)) {
        finish(true)
        return
      }
      if (isInterrupted(next, sawEffectiveTab)) {
        finish(false)
      }
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    unsubscribeStore = store.subscribe(evaluate)
    // Why: defer pending-bot clear so callers that clear then switch tab/bot/workspace commit first.
    unsubscribePendingBot = subscribeSharedBotPendingOpen(() => {
      if (done || pendingBotCheckQueued) {
        return
      }
      pendingBotCheckQueued = true
      void Promise.resolve().then(() => {
        pendingBotCheckQueued = false
        if (!done) {
          evaluate(store.getState())
        }
      })
    })
    timer = setTimeout(() => finish(false), PLUGIN_PANEL_SHOW_WAIT_MS)
  })
}
