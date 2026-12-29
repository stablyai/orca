import { useAppStore } from '@/store/index'
import { createLazyEventBridge, type IpcEventPayload } from '@/hooks/ipc-events/lazy-event-bridge'

type UiApi = Window['api']['ui']

// Why after restore: main holds extension tab requests until a restored workspace can take them.
// Register after registerBrowserRequestIpcBridge, whose listener takes those requests.
export function signalBrowserTabRequestsReadyAfterRestore(unsubs: (() => void)[]): void {
  if (useAppStore.getState().workspaceSessionReady) {
    window.api.ui.browserTabRequestsReady?.()
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.workspaceSessionReady) {
      unsubscribe()
      window.api.ui.browserTabRequestsReady?.()
    }
  })
  unsubs.push(unsubscribe)
}

// Route by proven workspace owner, not Active Server; this desktop’s runtime requests its own pages regardless of focus (#22275).
export function registerBrowserRequestIpcBridge(unsubs: (() => void)[]): void {
  // One queue for every request so a create, activate and close keep main's order while handlers load.
  const handlers = createLazyEventBridge(async () => {
    const [requests, activate] = await Promise.all([
      import('./browser-request-handlers'),
      import('./browser-tab-activate-request')
    ])
    return { ...requests, ...activate }
  })
  const createTab = handlers.bind(
    (module, data: IpcEventPayload<UiApi['onRequestTabCreate']>, activeWorktreeId: string | null) =>
      module.createRequestedBrowserTab(data, activeWorktreeId)
  )
  const { ui, browser } = window.api
  unsubs.push(
    handlers.dispose,
    ui.onRequestRemoteCliBrowserScope(
      handlers.bind((module, data: IpcEventPayload<UiApi['onRequestRemoteCliBrowserScope']>) =>
        module.answerRemoteCliBrowserScope(data)
      )
    ),
    // A request that names no workspace means the one on screen as it arrives, not once handlers load.
    ui.onRequestTabCreate((data) => createTab(data, useAppStore.getState().activeWorktreeId)),
    ui.onRequestTabSetProfile(
      handlers.bind((module, data: IpcEventPayload<UiApi['onRequestTabSetProfile']>) =>
        module.setRequestedBrowserTabProfile(data)
      )
    ),
    ui.onRequestTabClose(
      handlers.bind((module, data: IpcEventPayload<UiApi['onRequestTabClose']>) =>
        module.handleBrowserTabCloseRequest(data)
      )
    )
  )
  const subscribeActivate = browser?.onRequestTabActivate
  if (subscribeActivate) {
    unsubs.push(
      subscribeActivate(
        handlers.bind(
          (module, data: IpcEventPayload<Window['api']['browser']['onRequestTabActivate']>) =>
            module.activateRequestedBrowserTab(data)
        )
      )
    )
  }
}
