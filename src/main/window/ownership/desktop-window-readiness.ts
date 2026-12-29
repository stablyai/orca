import { appWindowByKey } from '../app-window-registry'

export type DesktopWindowReadinessSource = {
  readonly hasLayoutSubscription: (windowKey: string) => boolean
  readonly onLayoutSubscriptionReady: (listener: (windowKey: string) => void) => () => void
}

export function waitUntilDesktopWindowReady(
  readiness: DesktopWindowReadinessSource,
  windowKey: string,
  timeoutMs: number
): Promise<boolean> {
  const entry = appWindowByKey(windowKey)
  if (!entry) {
    return Promise.resolve(false)
  }
  if (readiness.hasLayoutSubscription(windowKey)) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const win = entry.window
    const contents = win.webContents
    const settle = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubscribeReady()
      win.off('closed', onFailure)
      contents.off('destroyed', onFailure)
      contents.off('render-process-gone', onFailure)
      contents.off('did-fail-load', onFailLoad)
      resolve(ready)
    }
    const onFailure = (): void => settle(false)
    const onFailLoad = (
      _event: Electron.Event,
      _errorCode: number,
      _errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (isMainFrame) {
        settle(false)
      }
    }
    const unsubscribeReady = readiness.onLayoutSubscriptionReady((readyKey) => {
      if (readyKey === windowKey) {
        settle(true)
      }
    })
    const timer = setTimeout(() => settle(false), timeoutMs)
    timer.unref?.()
    win.once('closed', onFailure)
    contents.once('destroyed', onFailure)
    contents.once('render-process-gone', onFailure)
    contents.on('did-fail-load', onFailLoad)
    if (readiness.hasLayoutSubscription(windowKey)) {
      settle(true)
    }
  })
}
