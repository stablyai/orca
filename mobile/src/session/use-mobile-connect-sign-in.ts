import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ConnectSignInPage } from '../bots/connectors/connect-host-trip'
import { usePhoneConnectTrips } from '../bots/connectors/use-phone-connect-trip'
import {
  useOpenUrlInOrca,
  type OpenUrlInOrcaController
} from '../browser/tab-navigation/use-open-url-in-orca'
import { sessionTabsListRead } from './tabs/mobile-session-tab-read-operations'
import type { MobileBrowserTab, MobileSessionTab } from './tabs/mobile-session-tabs'
import type { AuthoritativeBrowserSnapshot } from './tabs/authoritative-browser-snapshot-store'
import { subscribeToNothing } from '../../../src/shared/collections/subscribe-to-nothing'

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

type DirectSignInSnapshot = {
  tab: MobileBrowserTab
  epoch: string | null
  version: number | null
}

type SignInFallbackState = {
  hostId: string | undefined
  worktreeId: string
  tab: MobileBrowserTab
  capturedEpoch: string | null
  capturedVersion: number | null
  baselineRevision: number
  baselineEpoch: string | null
}

function readDirectSignInSnapshot(
  snapshot: unknown,
  browserPageId: string
): DirectSignInSnapshot | null {
  if (!snapshot || typeof snapshot !== 'object' || !('tabs' in snapshot)) {
    return null
  }
  if (!Array.isArray(snapshot.tabs)) {
    return null
  }
  let tab: MobileBrowserTab | null = null
  for (const candidate of snapshot.tabs) {
    if (isMobileBrowserTab(candidate) && candidate.browserPageId === browserPageId) {
      tab = candidate
      break
    }
  }
  if (!tab) {
    return null
  }
  const epoch =
    'publicationEpoch' in snapshot && typeof snapshot.publicationEpoch === 'string'
      ? snapshot.publicationEpoch
      : null
  const version =
    'snapshotVersion' in snapshot &&
    typeof snapshot.snapshotVersion === 'number' &&
    Number.isFinite(snapshot.snapshotVersion)
      ? snapshot.snapshotVersion
      : null
  return { tab, epoch, version }
}

function isSnapshotNewerThanCaptured(
  snapshot: AuthoritativeBrowserSnapshot,
  capturedEpoch: string | null,
  capturedVersion: number | null,
  baselineEpoch: string | null
): boolean {
  if (capturedVersion !== null && snapshot.epoch === capturedEpoch) {
    return snapshot.version > capturedVersion
  }
  if (
    baselineEpoch !== null &&
    capturedEpoch !== null &&
    baselineEpoch !== capturedEpoch &&
    snapshot.epoch === baselineEpoch
  ) {
    return false
  }
  return true
}

function isFallbackSupersededBySnapshot(
  latest: AuthoritativeBrowserSnapshot | null,
  fallback: SignInFallbackState
): boolean {
  if (!latest || latest.revision <= fallback.baselineRevision) {
    return false
  }
  return isSnapshotNewerThanCaptured(
    latest,
    fallback.capturedEpoch,
    fallback.capturedVersion,
    fallback.baselineEpoch
  )
}

export type MobileConnectSignInController = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'tabState' | 'tabApplication' | 'tabReconciliation' | 'bot'
> &
  OpenUrlInOrcaController

/** Coordinates connector sign-in trips and their browser sign-in sheet for a bot's session host. */
export function useMobileConnectSignIn(
  controller: MobileConnectSignInController,
  closePanel: () => void
) {
  const { client } = controller.connection
  const { hostId, worktreeId } = controller.route
  const { sessionTabs, sessionTabsRef } = controller.tabState
  const { fetchSessionTabs } = controller.tabReconciliation
  const { openBotPanel } = controller.bot
  const { getAuthoritativeBrowserSnapshot, subscribeAuthoritativeBrowserSnapshot } =
    controller.tabApplication
  const openInOrca = useOpenUrlInOrca(controller)
  // A Connect's sign-in shows in a sheet of its own, or as a new tab when the computer closed the trip's.
  const [signInPageId, setSignInPageId] = useState<string | null>(null)
  const [signInFallback, setSignInFallback] = useState<SignInFallbackState | null>(null)
  const showSignInRequestRef = useRef(0)
  useEffect(() => {
    showSignInRequestRef.current += 1
    setSignInPageId(null)
    setSignInFallback(null)
    return () => {
      showSignInRequestRef.current += 1
    }
  }, [hostId, worktreeId])

  const showSignIn = async (page: ConnectSignInPage) => {
    const requestId = ++showSignInRequestRef.current
    closePanel()
    if (!page.browserPageId) {
      setSignInPageId(null)
      setSignInFallback(null)
      openInOrca?.(page.url)
      return
    }
    setSignInFallback((prev) => (prev?.tab.browserPageId === page.browserPageId ? prev : null))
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
          const direct = readDirectSignInSnapshot(
            sessionTabsListRead.interpret(response),
            page.browserPageId
          )
          if (direct) {
            if (browserTabOf(sessionTabsRef.current, page.browserPageId)) {
              setSignInFallback(null)
              setSignInPageId(page.browserPageId)
              return
            }
            const currentAuthoritative = getAuthoritativeBrowserSnapshot()
            const alreadySuperseded =
              currentAuthoritative !== null &&
              direct.version !== null &&
              currentAuthoritative.epoch === direct.epoch &&
              currentAuthoritative.version > direct.version
            if (!alreadySuperseded) {
              setSignInPageId(page.browserPageId)
              setSignInFallback({
                hostId,
                worktreeId,
                tab: direct.tab,
                capturedEpoch: direct.epoch,
                capturedVersion: direct.version,
                baselineRevision: currentAuthoritative?.revision ?? 0,
                baselineEpoch: currentAuthoritative?.epoch ?? null
              })
              return
            }
          }
        }
      } catch {
        if (showSignInRequestRef.current !== requestId) {
          return
        }
      }
    }
    setSignInPageId(null)
    setSignInFallback(null)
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
  const pendingFallback =
    signInTrip &&
    signInFallback &&
    signInFallback.hostId === hostId &&
    signInFallback.worktreeId === worktreeId &&
    signInFallback.tab.browserPageId === signInPageId &&
    !liveSignInTab
      ? signInFallback
      : null
  const fallbackSuperseded = useSyncExternalStore(
    pendingFallback ? subscribeAuthoritativeBrowserSnapshot : subscribeToNothing,
    () =>
      pendingFallback
        ? isFallbackSupersededBySnapshot(getAuthoritativeBrowserSnapshot(), pendingFallback)
        : false
  )
  const liveSignInPageId = liveSignInTab?.browserPageId ?? null
  useEffect(() => {
    if (
      signInFallback &&
      (liveSignInPageId === signInFallback.tab.browserPageId || fallbackSuperseded)
    ) {
      setSignInFallback(null)
    }
  }, [fallbackSuperseded, liveSignInPageId, signInFallback])
  const fallbackSignInTab = pendingFallback && !fallbackSuperseded ? pendingFallback.tab : null
  const signInTab = (signInTrip && (liveSignInTab ?? fallbackSignInTab)) || null

  return { connectTrips, signInTrip, signInTab }
}
