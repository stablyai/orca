import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { isBlankBrowserUrl } from './pane-view/browser-url'
import {
  forgetDrawnBrowserUrl,
  rememberDrawnBrowserUrl,
  rememberedDrawnBrowserUrl
} from './drawn-browser-url-memory'

// How long after the tab opens the host's first address still counts as the page it opened with.
const FIRST_ADDRESS_WAIT_MS = 10_000

// The generation is bumped when the drawn tab must reopen: full screen came or went, or the tab came back from streaming.
export type DrawnTabPage = { url: string; generation: number }

type Args = {
  hostId: string
  worktreeId: string
  tabId: string
  hostUrl: string
  // This phone can draw pages on the current connection.
  localPossible: boolean
  // The app shell draws the tab over a served page and follows the tab's address itself.
  placesViews: boolean
}

/** The page a drawn tab is on, kept across tab switches until the host's own page moves on. */
export function useDrawnTabPage(args: Args): {
  page: DrawnTabPage
  setPage: Dispatch<SetStateAction<DrawnTabPage>>
  forget: () => void
} {
  const { hostId, worktreeId, tabId, hostUrl, localPossible, placesViews } = args
  // A tab switch remounts the surface; the drawn tab reopens on the page it had reached, not the host's address.
  const [page, setPage] = useState<DrawnTabPage>(() => ({
    url: rememberedDrawnBrowserUrl(hostId, worktreeId, tabId, hostUrl) ?? hostUrl,
    generation: 0
  }))
  const forget = useCallback(
    () => forgetDrawnBrowserUrl(hostId, worktreeId, tabId),
    [hostId, tabId, worktreeId]
  )

  // A new tab opens blank and learns its address from the host a moment later; reopen the drawn tab there. The drawn
  // tab does not report where it went, so later addresses are the host's page moving, not the tab's first page. The
  // shell keeps a placed view open and decides itself, so the placed view is not reopened here.
  const [openedAt] = useState(() => Date.now())
  useEffect(() => {
    if (isBlankBrowserUrl(hostUrl) || Date.now() - openedAt > FIRST_ADDRESS_WAIT_MS) {
      return
    }
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: the host reports a new tab's first address asynchronously, and whether it still counts as the tab's first page depends on the clock, so this cannot be derived during render. The one stale frame shows the blank page the user is already looking at.
    setPage((current) =>
      isBlankBrowserUrl(current.url)
        ? { url: hostUrl, generation: current.generation + (placesViews ? 0 : 1) }
        : current
    )
  }, [hostUrl, openedAt, placesViews])

  // On a connection that cannot draw (the relay), the user watches the host's page. Once that page moves, the drawn one
  // is out of date, so a return to a direct connection opens the host's page. A brief drop moves nothing and keeps it.
  const hostUrlWhenDrawable = useRef(hostUrl)
  useEffect(() => {
    if (localPossible) {
      hostUrlWhenDrawable.current = hostUrl
      return
    }
    if (placesViews || hostUrl === hostUrlWhenDrawable.current) {
      return
    }
    hostUrlWhenDrawable.current = hostUrl
    forget()
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: whether the host's page moved while it was the one on screen depends on the connection at that moment, which a later render cannot tell.
    setPage((current) => ({ url: hostUrl, generation: current.generation + 1 }))
  }, [forget, hostUrl, localPossible, placesViews])

  return { page, setPage, forget }
}

/** Remembers the page while the phone draws the tab itself. */
export function useRememberDrawnTabPage(
  drawn: boolean,
  { hostId, worktreeId, tabId, hostUrl }: Args,
  url: string
): void {
  // Keeps the host's address from when the drawn page last changed. If the host's page moves on its own after that, the
  // entry must stop matching, so a later address is never written over it.
  const reached = useRef({ url, hostUrl })
  useEffect(() => {
    if (reached.current.url !== url) {
      reached.current = { url, hostUrl }
    }
    if (drawn) {
      rememberDrawnBrowserUrl(hostId, worktreeId, tabId, reached.current)
    }
  }, [drawn, hostId, hostUrl, tabId, url, worktreeId])
}

/** Hands the drawn page to the streamed pane when the connection moves to the relay, which cannot carry a drawn tab. */
export function useRelayHandoff(
  drawn: boolean,
  { hostUrl, localPossible }: Args,
  url: string,
  setHandoffUrl: (url: string | null) => void
): void {
  const wasDrawn = useRef(false)
  useEffect(() => {
    if (localPossible) {
      wasDrawn.current = drawn
      if (drawn) {
        // Back on a direct connection the drawn tab holds the page itself.
        setHandoffUrl(null)
      }
      return
    }
    if (wasDrawn.current && url !== hostUrl) {
      setHandoffUrl(url)
    }
    wasDrawn.current = false
  }, [drawn, hostUrl, localPossible, setHandoffUrl, url])
}
