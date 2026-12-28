import type { BrowserWindow } from 'electron'
import { isWindowShownAndVisible } from '../../window/visibility/main-window-visibility'
import { mainProcessState as state } from '../main-process-state'

export function isWindowReadyForRecoveredPrompt(window: BrowserWindow): boolean {
  if (!isWindowShownAndVisible(window)) {
    return false
  }
  const contents = window.webContents
  return !contents.isDestroyed() && !contents.isCrashed()
}

/** Delays the Safe Graphics Mode confirmation until the window is visibly shown with a live, loaded renderer. */
export function watchGpuFallbackRecoveredLaunchPrompt(
  window: BrowserWindow,
  onReady: () => void
): void {
  const marker = state.activeGpuFallbackMarker
  if (!marker || marker.userConfirmed || window.isDestroyed()) {
    return
  }
  const contents = window.webContents
  if (contents.isDestroyed()) {
    return
  }

  let disposed = false
  let windowShown = false
  let documentLoaded = false
  let documentLoadFailed = false
  let rendererGone = false
  let rendererUnresponsive = false

  const cleanup = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    window.removeListener('show', onShow)
    window.removeListener('restore', onShow)
    window.removeListener('focus', onShow)
    window.removeListener('hide', onHide)
    window.removeListener('minimize', onHide)
    window.removeListener('unresponsive', onUnresponsive)
    window.removeListener('responsive', onResponsive)
    window.removeListener('closed', cleanup)
    contents.removeListener('did-start-navigation', onDidStartNavigation)
    contents.removeListener('did-fail-load', onDidFailLoad)
    contents.removeListener('did-finish-load', onDidFinishLoad)
    contents.removeListener('render-process-gone', onRenderProcessGone)
    contents.removeListener('destroyed', cleanup)
  }

  const tryPresent = (): void => {
    const currentMarker = state.activeGpuFallbackMarker
    if (!currentMarker || currentMarker.userConfirmed) {
      cleanup()
      return
    }
    if (
      disposed ||
      !windowShown ||
      !documentLoaded ||
      documentLoadFailed ||
      rendererGone ||
      rendererUnresponsive ||
      state.isQuitting ||
      !isWindowReadyForRecoveredPrompt(window)
    ) {
      return
    }
    cleanup()
    onReady()
  }

  const onShow = (): void => {
    windowShown = true
    tryPresent()
  }
  const onHide = (): void => {
    windowShown = false
  }
  const onUnresponsive = (): void => {
    rendererUnresponsive = true
  }
  const onResponsive = (): void => {
    rendererUnresponsive = false
    tryPresent()
  }
  const onDidStartNavigation = (details: {
    isMainFrame?: boolean
    isSameDocument?: boolean
  }): void => {
    if (!details?.isMainFrame || details.isSameDocument) {
      return
    }
    documentLoaded = false
    documentLoadFailed = false
    rendererUnresponsive = false
  }
  const onDidFailLoad = (
    _event: unknown,
    errorCode: number,
    _errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean
  ): void => {
    // -3 (ERR_ABORTED) is a superseded navigation; Electron still emits did-finish-load for error pages.
    if (isMainFrame && errorCode !== -3) {
      documentLoaded = false
      documentLoadFailed = true
    }
  }
  const onDidFinishLoad = (): void => {
    if (documentLoadFailed) {
      return
    }
    rendererGone = false
    documentLoaded = true
    rendererUnresponsive = false
    tryPresent()
  }
  const onRenderProcessGone = (): void => {
    rendererGone = true
    documentLoaded = false
    documentLoadFailed = false
    rendererUnresponsive = false
  }

  window.on('show', onShow)
  window.on('restore', onShow)
  window.on('focus', onShow)
  window.on('hide', onHide)
  window.on('minimize', onHide)
  window.on('unresponsive', onUnresponsive)
  window.on('responsive', onResponsive)
  window.on('closed', cleanup)
  contents.on('did-start-navigation', onDidStartNavigation)
  contents.on('did-fail-load', onDidFailLoad)
  contents.on('did-finish-load', onDidFinishLoad)
  contents.on('render-process-gone', onRenderProcessGone)
  contents.on('destroyed', cleanup)
}
