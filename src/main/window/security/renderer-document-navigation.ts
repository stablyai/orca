import type { WebContents } from 'electron'

/** Preload privilege boundary: exact file host/path (query/hash may vary), or same HTTP(S) origin. Broadening this grants foreign pages the Orca bridge. */
export function isRendererDocumentNavigation(currentUrl: string, nextUrl: string): boolean {
  try {
    const current = new URL(currentUrl)
    const next = new URL(nextUrl)
    if (current.protocol === 'file:') {
      return (
        next.protocol === 'file:' &&
        next.host === current.host &&
        next.pathname === current.pathname
      )
    }
    return (
      (current.protocol === 'http:' || current.protocol === 'https:') &&
      (next.protocol === 'http:' || next.protocol === 'https:') &&
      next.origin === current.origin
    )
  } catch {
    return false
  }
}

export function registerRendererDocumentNavigation(
  webContents: Pick<WebContents, 'getURL' | 'isLoadingMainFrame' | 'on'> &
    Partial<Pick<WebContents, 'off' | 'removeListener'>>,
  onStarted: () => (() => void) | void
): () => void {
  let documentGeneration = 0
  let fenceGeneration = 0
  let fenceActive = false
  let cancelReload: (() => void) | null = null
  const restoreSurvivingDocument = (): void => {
    if (
      !fenceActive ||
      fenceGeneration !== documentGeneration ||
      webContents.isLoadingMainFrame()
    ) {
      return
    }
    fenceActive = false
    const cancel = cancelReload
    cancelReload = null
    cancel?.()
  }
  // Blocked external links also emit did-start-loading while the privileged document survives.
  const onDidStartNavigation = (
    _event: unknown,
    url: string,
    isSameDocument: boolean,
    isMainFrame: boolean
  ): void => {
    if (
      isMainFrame &&
      !isSameDocument &&
      isRendererDocumentNavigation(webContents.getURL(), url) &&
      !fenceActive
    ) {
      fenceActive = true
      fenceGeneration = documentGeneration
      cancelReload = onStarted() ?? null
    }
  }
  const onDidFailProvisionalLoad = (
    _event: unknown,
    _errorCode: number,
    _errorDescription: string,
    _validatedUrl: string,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame) {
      return
    }
    queueMicrotask(restoreSurvivingDocument)
  }
  const onWillNavigate = (
    event: { defaultPrevented: boolean },
    _url: string,
    _sameDocument: boolean,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame) {
      return
    }
    queueMicrotask(() => {
      if (event.defaultPrevented) {
        restoreSurvivingDocument()
      }
    })
  }
  const onDidFrameNavigate = (
    _event: unknown,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean
  ): void => {
    if (isMainFrame) {
      documentGeneration += 1
      fenceActive = false
      cancelReload = null
    }
  }
  webContents.on('did-start-navigation', onDidStartNavigation)
  webContents.on('did-fail-provisional-load', onDidFailProvisionalLoad)
  webContents.on('will-navigate', onWillNavigate)
  webContents.on('did-stop-loading', restoreSurvivingDocument)
  webContents.on('did-frame-navigate', onDidFrameNavigate)
  return () => {
    fenceActive = false
    cancelReload = null
    const off = (webContents.off ?? webContents.removeListener)?.bind(webContents)
    if (!off) {
      return
    }
    off('did-start-navigation', onDidStartNavigation)
    off('did-fail-provisional-load', onDidFailProvisionalLoad)
    off('will-navigate', onWillNavigate)
    off('did-stop-loading', restoreSurvivingDocument)
    off('did-frame-navigate', onDidFrameNavigate)
  }
}
