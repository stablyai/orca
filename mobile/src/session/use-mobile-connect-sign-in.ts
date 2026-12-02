import { useEffect, useRef, useState } from 'react'
import type { ConnectSignInPage } from '../bots/connectors/connect-host-trip'
import { usePhoneConnectTrips } from '../bots/connectors/use-phone-connect-trip'
import { useOpenUrlInOrca } from '../browser/tab-navigation/use-open-url-in-orca'
import { sessionTabsListRead } from './tabs/mobile-session-tab-read-operations'
import type { MobileBrowserTab, MobileSessionTab } from './tabs/mobile-session-tabs'
import type { MobileSessionController } from './use-mobile-session-controller'

function isMobileBrowserTab(candidate: unknown): candidate is MobileBrowserTab {
  if (!candidate || typeof candidate !== 'object') {
    return false
  }
  const tab = candidate
  return (
    'type' in tab &&
    tab.type === 'browser' &&
    'id' in tab &&
    typeof tab.id === 'string' &&
    'title' in tab &&
    typeof tab.title === 'string' &&
    'browserWorkspaceId' in tab &&
    typeof tab.browserWorkspaceId === 'string' &&
    'browserPageId' in tab &&
    typeof tab.browserPageId === 'string' &&
    'url' in tab &&
    typeof tab.url === 'string' &&
    'loading' in tab &&
    typeof tab.loading === 'boolean' &&
    'loadError' in tab &&
    (typeof tab.loadError === 'string' || tab.loadError === null) &&
    'canGoBack' in tab &&
    typeof tab.canGoBack === 'boolean' &&
    'canGoForward' in tab &&
    typeof tab.canGoForward === 'boolean' &&
    'isActive' in tab &&
    typeof tab.isActive === 'boolean'
  )
}

function browserTabOf(tabs: readonly MobileSessionTab[], browserPageId: string | null) {
  return browserPageId
    ? tabs.find(
        (tab): tab is MobileBrowserTab =>
          tab.type === 'browser' && tab.browserPageId === browserPageId
      )
    : undefined
}

function browserTabInSnapshot(snapshot: unknown, browserPageId: string): MobileBrowserTab | null {
  if (!snapshot || typeof snapshot !== 'object' || !('tabs' in snapshot)) {
    return null
  }
  if (!Array.isArray(snapshot.tabs)) {
    return null
  }
  for (const candidate of snapshot.tabs) {
    if (isMobileBrowserTab(candidate) && candidate.browserPageId === browserPageId) {
      return candidate
    }
  }
  return null
}

/** Coordinates connector sign-in trips and their browser sign-in sheet for a bot's session host. */
export function useMobileConnectSignIn(
  controller: MobileSessionController,
  closePanel: () => void
) {
  const { client, worktreeId, sessionTabs, sessionTabsRef, fetchSessionTabs, openBotPanel } =
    controller
  const openInOrca = useOpenUrlInOrca(controller)
  // A Connect's sign-in shows in a sheet of its own, or as a new tab when the computer closed the trip's.
  const [signInPageId, setSignInPageId] = useState<string | null>(null)
  const [signInFallback, setSignInFallback] = useState<{
    tab: MobileBrowserTab
    staleTabs: readonly MobileSessionTab[]
  } | null>(null)
  const showSignInRequestRef = useRef(0)
  useEffect(() => {
    showSignInRequestRef.current += 1
    setSignInPageId(null)
    setSignInFallback(null)
    return () => {
      showSignInRequestRef.current += 1
    }
  }, [worktreeId])

  const showSignIn = async (page: ConnectSignInPage) => {
    const requestId = ++showSignInRequestRef.current
    closePanel()
    if (!page.browserPageId) {
      openInOrca?.(page.url)
      return
    }
    if (browserTabOf(sessionTabsRef.current, page.browserPageId)) {
      setSignInFallback(null)
      setSignInPageId(page.browserPageId)
      return
    }
    await fetchSessionTabs()
    if (showSignInRequestRef.current !== requestId) {
      return
    }
    if (browserTabOf(sessionTabsRef.current, page.browserPageId)) {
      setSignInFallback(null)
      setSignInPageId(page.browserPageId)
      return
    }
    // Direct RPC bypasses blurred-session reconciliation inactivity and refocus barriers; fall back to opening a tab on failure or absence.
    if (client) {
      try {
        const response = await sessionTabsListRead.request(client, {
          worktree: `id:${worktreeId}`
        })
        if (showSignInRequestRef.current !== requestId) {
          return
        }
        if (response.ok) {
          const tab = browserTabInSnapshot(
            sessionTabsListRead.interpret(response),
            page.browserPageId
          )
          if (tab) {
            setSignInPageId(page.browserPageId)
            setSignInFallback(
              browserTabOf(sessionTabsRef.current, page.browserPageId)
                ? null
                : { tab, staleTabs: sessionTabsRef.current }
            )
            return
          }
        }
      } catch {
        if (showSignInRequestRef.current !== requestId) {
          return
        }
      }
    }
    openInOrca?.(page.url)
  }

  const connectTrips = usePhoneConnectTrips(client, worktreeId, {
    show: openInOrca ? (page) => void showSignIn(page) : null,
    reopen: (back) => {
      showSignInRequestRef.current += 1
      setSignInPageId(null)
      setSignInFallback(null)
      openBotPanel({ settings: back })
    }
  })

  const trip = connectTrips.current
  // Only the waiting trip's own page: one that ended or was replaced meanwhile never shows.
  const signInTrip =
    trip?.trip.status === 'waiting' && trip.trip.page?.browserPageId === signInPageId ? trip : null
  const liveSignInTab = browserTabOf(sessionTabs, signInPageId)
  const fallbackSignInTab =
    signInFallback &&
    signInFallback.tab.browserPageId === signInPageId &&
    sessionTabs === signInFallback.staleTabs
      ? signInFallback.tab
      : null
  const signInTab = (signInTrip && (liveSignInTab ?? fallbackSignInTab)) || null

  return { connectTrips, signInTrip, signInTab }
}
