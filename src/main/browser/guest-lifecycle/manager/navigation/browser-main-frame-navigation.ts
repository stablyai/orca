export function isChromiumInternalErrorUrl(url: string): boolean {
  return url.startsWith('chrome-error://')
}

export type PendingMainFrameNavigation = {
  currentUrl: string
  supersededUrls: string[]
  /** A link or script in the guest's own page started it, not an opener or the browser. */
  startedByOwnPage: boolean
}

export function isStartedByOwnPage(
  guest: Electron.WebContents,
  initiator: Electron.WebFrameMain | null | undefined
): boolean {
  try {
    if (!initiator || initiator.isDestroyed()) {
      return false
    }
    const initiatorTop = initiator.top
    return initiatorTop ? initiatorTop.frameTreeNodeId === guest.mainFrame.frameTreeNodeId : false
  } catch {
    return false
  }
}
