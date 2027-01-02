import type { MobileSessionGroups } from './mobile-session-groups'
import { WorkspacePeerContext } from '../navigation/workspace-peer-route'
import { useContext, useLayoutEffect, useRef } from 'react'
import { createNonSecureContextUuid as createBrowserPageId } from '#shared/identifiers/non-secure-context-uuid'
import { isBlankBrowserUrl, normalizeBrowserUrl } from '../browser/pane-view/browser-url'
import { markNewBrowserTabForAddressFocus } from '../browser/pane-view/new-browser-tab-address-focus'
import {
  markPhoneOpenedBrowserPage,
  unmarkPhoneOpenedBrowserPage
} from '../browser/pane-view/mobile-browser-view-mode-state'
import { translate } from '../i18n/mobile-i18n'
import { browserReload } from '../browser/page-interaction/mobile-browser-command-operations'
import { sessionBrowserTabCreate } from '../browser/tab-navigation/mobile-session-browser-operations'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { reconnectedAfterLostReply } from '../transport/rpc/lost-reply'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { dropPendingTab, lostTabDeadline } from './tabs/pending-new-tab'
import { useCreateMarkdownNote } from './use-create-markdown-note'
import { failToast } from '../components/feedback/fail-toast'

const PENDING_BROWSER_FOCUS_TIMEOUT_MS = 15_000

function useCurrentBrowserRoute(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'selection'>
) {
  const { hostId, worktreeId } = scope.route
  const { client } = scope.connection
  const peer = useContext(WorkspacePeerContext)
  const { pendingBrowserFocusPageIdRef } = scope.selection
  const activeRouteRef = useRef<{
    client: typeof client
    hostId: string
    worktreeId: string
    peer: typeof peer
    provisionalFocusId: string | null
  } | null>(null)
  useLayoutEffect(() => {
    const route = { client, hostId, worktreeId, peer, provisionalFocusId: null }
    activeRouteRef.current = route
    return () => {
      activeRouteRef.current = null
      if (pendingBrowserFocusPageIdRef.current === route.provisionalFocusId) {
        pendingBrowserFocusPageIdRef.current = null
      }
    }
  }, [client, hostId, worktreeId, peer, pendingBrowserFocusPageIdRef])

  // Confirmed tabs can arrive on a replacement connection to the same workspace.
  useLayoutEffect(() => {
    return () => {
      pendingBrowserFocusPageIdRef.current = null
    }
  }, [hostId, worktreeId, peer, pendingBrowserFocusPageIdRef])

  return () => {
    const route = activeRouteRef.current
    return route?.hostId === hostId && route.worktreeId === worktreeId && route.peer === peer
      ? route
      : null
  }
}

/** Older hosts drop tabCreate.page and mint their own id, so the mark follows the page that was made. */
function keepPhoneOpenedMark(
  worktreeId: string,
  provisionalPageId: string,
  createdPageId: string | null | undefined
) {
  if (createdPageId === provisionalPageId) {
    return
  }
  unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
  if (createdPageId) {
    markPhoneOpenedBrowserPage(worktreeId, createdPageId)
  }
}

export function useMobileSessionContentCreateActions(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'creation'
    | 'selection'
    | 'hostFeatures'
    | 'feedback'
    | 'tabReconciliation'
  >
) {
  const { worktreeId } = scope.route
  const { client, workspaceServer } = scope.connection
  const currentBrowserRoute = useCurrentBrowserRoute(scope)
  const { tabSwitchSeqRef, sessionTabsRef, activeSessionTabIdRef } = scope.tabState
  const { setCreatingBrowser, setCreateError, setPendingTab } = scope.creation
  const { pendingBrowserFocusPageIdRef, switchSessionTabRef, handleCreateBrowserRef, linkTabRef } =
    scope.selection
  const { browserScreencastSupportedRef } = scope.hostFeatures
  const { scheduleDelayedAction, showToast } = scope.feedback
  const { fetchSessionTabs, fetchPendingBrowserSessionTabs } = scope.tabReconciliation
  const creatingPageIdRef = useRef<string | null>(null)
  const waitingForBrowser = useRef<((canRetry: boolean) => void)[]>([])
  const handleCreateMarkdownNote = useCreateMarkdownNote(scope)
  function reportFailure(err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : translate(
            'session.useContentCreateActions.browserCreateFailed',
            'Failed to create browser'
          )
    setCreateError(message)
    failToast(showToast, message, 1800)
  }

  function pollForCreatedTab() {
    void fetchSessionTabs()
    scheduleDelayedAction(() => void fetchPendingBrowserSessionTabs(), 400)
    scheduleDelayedAction(() => void fetchPendingBrowserSessionTabs(), 1200)
  }

  /** The computer may be making it still: it opens once the list names it. */
  function waitForUnconfirmedTab({
    pageId,
    sentAt,
    focusAddress,
    giveUp
  }: {
    pageId: string
    sentAt: number
    focusAddress: boolean
    giveUp: () => void
  }) {
    pendingBrowserFocusPageIdRef.current = pageId
    if (focusAddress) {
      markNewBrowserTabForAddressFocus(pageId)
    }
    void fetchPendingBrowserSessionTabs()
    scheduleDelayedAction(
      () => {
        if (pendingBrowserFocusPageIdRef.current === pageId) {
          pendingBrowserFocusPageIdRef.current = null
          giveUp()
        }
      },
      lostTabDeadline(sentAt) - Date.now()
    )
  }

  async function handleCreateBrowser(
    rawUrl?: string,
    profileId?: string,
    tappedLink = false
  ): Promise<boolean> {
    const route = currentBrowserRoute()
    if (!client || creatingPageIdRef.current || route?.client !== client) {
      return false
    }
    // Read capability via ref so pre-probe taps and old callbacks see the current host facts.
    if (browserScreencastSupportedRef.current !== true) {
      failToast(
        showToast,
        translate(
          'session.useContentCreateActions.browserStreamingUnavailable',
          "This host can't stream browser tabs"
        ),
        1600
      )
      return false
    }
    const useHomePage = rawUrl === undefined && !workspaceServer
    const url = normalizeBrowserUrl(rawUrl ?? 'about:blank')
    if (!url) {
      const message = translate('session.useContentCreateActions.invalidUrl', 'Enter a valid URL')
      setCreateError(message)
      failToast(showToast, message, 1400)
      return false
    }

    // Mark a preallocated id before sending so snapshots arriving before the reply mount in mobile view.
    const provisionalPageId = createBrowserPageId()
    markPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
    // The renderer can publish a link tab long before its guest registers. A blank tab needs address focus.
    const isLink = !isBlankBrowserUrl(url)
    const blankSwitchSeq = isLink ? null : ++tabSwitchSeqRef.current
    route.provisionalFocusId = isLink ? provisionalPageId : null
    pendingBrowserFocusPageIdRef.current = route.provisionalFocusId
    linkTabRef.current.pageId = tappedLink ? route.provisionalFocusId : null
    // A second tap can arrive before the busy state renders.
    creatingPageIdRef.current = provisionalPageId
    setCreatingBrowser({ pageId: provisionalPageId, isLink })
    setCreateError('')
    const dropPending = () => dropPendingTab(setPendingTab, provisionalPageId)
    if (!tappedLink) {
      setPendingTab({
        key: provisionalPageId,
        type: 'browser',
        title: translate('session.sheets.browser', 'Browser'),
        agentId: null,
        fromTabId: activeSessionTabIdRef.current,
        openTabIds: new Set(sessionTabsRef.current.map((tab) => tab.id))
      })
      scheduleDelayedAction(dropPending, PENDING_BROWSER_FOCUS_TIMEOUT_MS)
    }
    let responseReceived = false
    const sentAt = Date.now()
    try {
      const response = await sessionBrowserTabCreate.request(
        client,
        {
          worktree: `id:${worktreeId}`,
          url,
          page: provisionalPageId,
          ...(useHomePage ? { useHomePage: true } : {}),
          activate: true,
          waitForRegistration: true,
          ...(profileId ? { profileId } : {})
        },
        { timeoutMs: 30_000 }
      )
      responseReceived = true
      if (!response.ok) {
        unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
      }
      const created = interpretOrThrowRefusalMessage(
        () => sessionBrowserTabCreate.interpret(response),
        ''
      )
      // Reconcile module-level mobile origin marks even if the screen unmounted while create was in flight.
      keepPhoneOpenedMark(worktreeId, provisionalPageId, created.browserPageId)
      // A snapshot consumed the request or a newer selection replaced it.
      if (
        currentBrowserRoute() !== route ||
        (isLink && pendingBrowserFocusPageIdRef.current !== provisionalPageId)
      ) {
        return true
      }
      const createdPageId = created.browserPageId
      if (!createdPageId) {
        if (isLink) {
          pendingBrowserFocusPageIdRef.current = null
        }
        pollForCreatedTab()
        return true
      }
      const publishedTab = sessionTabsRef?.current?.find(
        (tab) => tab.type === 'browser' && tab.browserPageId === createdPageId
      )
      if (!isLink) {
        if (!useHomePage || !created.homePageUsed) {
          markNewBrowserTabForAddressFocus(createdPageId)
        }
        if (tabSwitchSeqRef.current !== blankSwitchSeq) {
          if (!publishedTab) {
            void fetchSessionTabs()
          }
          return true
        }
      }
      if (linkTabRef.current.pageId !== null) {
        linkTabRef.current.pageId = createdPageId
      }
      if (publishedTab) {
        // Still awaited as the switch asks whether a tapped link opened it.
        pendingBrowserFocusPageIdRef.current = createdPageId
        switchSessionTabRef?.current?.(publishedTab)
        pendingBrowserFocusPageIdRef.current = null
        return true
      }
      route.provisionalFocusId = null
      pendingBrowserFocusPageIdRef.current = createdPageId
      // Stop waiting if the page closes before a snapshot publishes it, so recovery polling does not run forever.
      scheduleDelayedAction(() => {
        if (pendingBrowserFocusPageIdRef.current === createdPageId) {
          pendingBrowserFocusPageIdRef.current = null
        }
      }, PENDING_BROWSER_FOCUS_TIMEOUT_MS)
      pollForCreatedTab()
      return true
    } catch (err) {
      const answersPick = () =>
        isLink
          ? pendingBrowserFocusPageIdRef.current === provisionalPageId
          : tabSwitchSeqRef.current === blankSwitchSeq
      if (!responseReceived && (await reconnectedAfterLostReply(client, err, sentAt))) {
        if (currentBrowserRoute() && answersPick()) {
          waitForUnconfirmedTab({
            pageId: provisionalPageId,
            sentAt,
            focusAddress: !isLink && !useHomePage,
            giveUp: () => {
              dropPending()
              reportFailure(err)
            }
          })
        }
        return true
      }
      dropPending()
      // Clear provisional marks on known-unsent pre-send errors; keep them when delivery is ambiguous.
      if (!responseReceived && !isRpcDeliveryUnknown(err)) {
        unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
      }
      if (pendingBrowserFocusPageIdRef.current === provisionalPageId) {
        pendingBrowserFocusPageIdRef.current = null
      }
      if (!currentBrowserRoute()) {
        return false
      }
      reportFailure(err)
      return false
    } finally {
      creatingPageIdRef.current = null
      // A transport failure can precede the disconnected render. Leave the sheet open for another choice.
      for (const release of waitingForBrowser.current) {
        release(responseReceived)
      }
      waitingForBrowser.current.length = 0
      setCreatingBrowser(null)
    }
  }
  handleCreateBrowserRef.current = (url, onBusy, tappedLink) => {
    if (creatingPageIdRef.current && onBusy) {
      onBusy(
        new Promise((release) => {
          waitingForBrowser.current.push(release)
        })
      )
    }
    return handleCreateBrowser(url, undefined, tappedLink)
  }

  async function handleBrowserHardReload(tab: Extract<MobileSessionTab, { type: 'browser' }>) {
    if (!client || !tab.browserPageId || tab.browserPageId === creatingPageIdRef.current) {
      failToast(
        showToast,
        translate(
          'session.useContentCreateActions.browserUnavailable',
          'Browser page is not available yet.'
        ),
        1500
      )
      return
    }
    try {
      const response = await browserReload.request(
        client,
        { worktree: `id:${worktreeId}`, page: tab.browserPageId, ignoreCache: true },
        { timeoutMs: 15_000 }
      )
      interpretOrThrowRefusalMessage(() => browserReload.interpret(response), '')
      scheduleDelayedAction(() => void fetchSessionTabs(), 250)
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : translate(
              'session.useContentCreateActions.browserCommandFailed',
              'Browser command failed'
            )
      failToast(showToast, message, 1600)
    }
  }
  return {
    handleCreateMarkdownNote,
    handleCreateBrowser,
    handleBrowserHardReload
  }
}
