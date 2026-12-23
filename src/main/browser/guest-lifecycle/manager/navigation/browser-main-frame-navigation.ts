export function isChromiumInternalErrorUrl(url: string): boolean {
  return url.startsWith('chrome-error://')
}

export type GuestHttpStatusEntry = { status: number; pathKey: string }

export function httpStatusPathKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return rawUrl
  }
}

export function recordGuestHttpStatus(
  statuses: Map<number, GuestHttpStatusEntry>,
  guest: Pick<Electron.WebContents, 'id' | 'getURL'>,
  url: string,
  httpResponseCode?: number
): void {
  if (typeof httpResponseCode === 'number' && httpResponseCode > 0) {
    statuses.set(guest.id, {
      status: httpResponseCode,
      pathKey: httpStatusPathKey(guest.getURL() || url)
    })
  } else {
    statuses.delete(guest.id)
  }
}

export type PendingMainFrameNavigation = {
  currentUrl: string
  supersededUrls: string[]
  /** A link or script in the guest's own page started it, not an opener or the browser. */
  startedByOwnPage: boolean
  /** Already finished when it started, so it cannot fail later. */
  sameDocument: boolean
}

export type StartedNavigation = Omit<PendingMainFrameNavigation, 'supersededUrls'>

export function supersedePendingNavigation(
  pending: PendingMainFrameNavigation | undefined,
  started: StartedNavigation
): PendingMainFrameNavigation {
  const supersededUrls = pending?.supersededUrls ?? []
  return {
    ...started,
    supersededUrls:
      pending && !pending.sameDocument ? [...supersededUrls, pending.currentUrl] : supersededUrls
  }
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

/** The guest's top document itself started it, not one of its frames, an opener or the browser. */
export function isStartedByTopDocument(
  guest: Electron.WebContents,
  initiator: Electron.WebFrameMain | null | undefined
): boolean {
  try {
    return Boolean(
      initiator &&
      !initiator.isDestroyed() &&
      initiator.frameTreeNodeId === guest.mainFrame.frameTreeNodeId
    )
  } catch {
    return false
  }
}
