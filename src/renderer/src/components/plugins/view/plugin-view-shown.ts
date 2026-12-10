import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { AppState } from '@/store/types'

export const PLUGIN_PANEL_SHOW_WAIT_MS = 1_000

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: Pick<
    AppState,
    'activeView' | 'activeWorktreeId' | 'rightSidebarOpen' | 'rightSidebarTab'
  > & { rightSidebarEffectiveTab?: AppState['rightSidebarEffectiveTab'] },
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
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
    state.rightSidebarEffectiveTab === tabKey

  const isInterrupted = (state: AppState, sawEffectiveTab: boolean): boolean =>
    isSuperseded() ||
    !canShowRightSidebarForView(state.activeView) ||
    state.activeWorktreeId !== initialWorktreeId ||
    !state.rightSidebarOpen ||
    (sawEffectiveTab && state.rightSidebarEffectiveTab === null)

  return new Promise((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribe = (): void => {}
    const onAbort = (): void => finish(false)

    const finish = (shown: boolean): void => {
      if (done) {
        return
      }
      done = true
      try {
        clearTimeout(timer)
        unsubscribe()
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

    signal?.addEventListener('abort', onAbort, { once: true })
    unsubscribe = store.subscribe((next) => {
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
    })
    timer = setTimeout(() => finish(false), PLUGIN_PANEL_SHOW_WAIT_MS)
  })
}
