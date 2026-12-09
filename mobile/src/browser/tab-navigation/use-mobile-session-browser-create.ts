import { useEffect, useRef } from 'react'
import { createNonSecureContextUuid as createBrowserPageId } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import { translate } from '../../i18n/mobile-i18n'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileSessionTerminalCreateActionsModel } from '../../terminal/session/creation/use-mobile-session-terminal-create-actions'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { interpretOrThrowRefusalMessage } from '../../transport/rpc/rpc-refusal-message'
import { isBlankBrowserUrl, normalizeBrowserUrl } from '../pane-view/browser-url'
import {
  markPhoneOpenedBrowserPage,
  unmarkPhoneOpenedBrowserPage
} from '../pane-view/mobile-browser-view-mode-state'
import { markNewBrowserTabForAddressFocus } from '../pane-view/new-browser-tab-address-focus'
import { useBrowserBinaryScreencastGrant } from '../screencast/use-browser-binary-screencast-grant'
import { sessionBrowserTabCreate } from './mobile-session-browser-operations'
import {
  canAutoFocusCreatedBrowserTab,
  findBrowserTabByPageId,
  matchesPendingBrowserCreateIntent,
  type PendingBrowserCreateIntent,
  type PendingBrowserFocusOrigin
} from './pending-browser-tab-create'

const PENDING_BROWSER_FOCUS_TIMEOUT_MS = 15_000

export type BrowserCreateScope = MobileSessionTerminalCreateActionsModel & {
  pendingBrowserFocusOriginRef?: { current: PendingBrowserFocusOrigin | null }
  binaryScreencastGrantedRef?: { current: boolean }
}

export function useMobileSessionBrowserCreate(scope: BrowserCreateScope) {
  const {
    worktreeId,
    client,
    connState,
    creatingBrowser,
    setCreatingBrowser,
    setCreateError,
    pendingBrowserFocusPageIdRef,
    pendingBrowserFocusOriginRef,
    activeSessionTabIdRef,
    sessionTabsRef,
    switchSessionTabRef,
    handleCreateBrowserRef,
    browserScreencastSupportedRef,
    scheduleDelayedAction,
    showToast,
    fetchSessionTabs,
    fetchPendingBrowserSessionTabs
  } = scope
  const hookBinaryScreencastGranted = useBrowserBinaryScreencastGrant()
  const localBinaryGrantRef = useRef(hookBinaryScreencastGranted)
  localBinaryGrantRef.current = hookBinaryScreencastGranted
  const binaryScreencastGrantedRef = scope.binaryScreencastGrantedRef ?? localBinaryGrantRef
  const mountedRef = useRef(true)
  const creatingBrowserLockRef = useRef(false)
  const pendingCreateIntentRef = useRef<PendingBrowserCreateIntent | null>(null)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (
      pendingCreateIntentRef.current &&
      pendingCreateIntentRef.current.worktreeId !== worktreeId
    ) {
      pendingCreateIntentRef.current = null
    }
  }, [worktreeId])

  const clearPendingFocusIfMatching = (pageId: string) => {
    if (pendingBrowserFocusPageIdRef.current === pageId) {
      pendingBrowserFocusPageIdRef.current = null
    }
    if (pendingBrowserFocusOriginRef?.current?.pageId === pageId) {
      pendingBrowserFocusOriginRef.current = null
    }
  }

  const armPendingFocus = (pageId: string, originActiveTabId: string | null) => {
    pendingBrowserFocusPageIdRef.current = pageId
    if (pendingBrowserFocusOriginRef) {
      pendingBrowserFocusOriginRef.current = { pageId, originActiveTabId }
    }
  }

  const adoptExistingBrowserTab = (
    tab: Extract<MobileSessionTab, { type: 'browser' }>,
    intent: Pick<PendingBrowserCreateIntent, 'provisionalPageId' | 'url' | 'originActiveTabId'>
  ) => {
    pendingCreateIntentRef.current = null
    markPhoneOpenedBrowserPage(worktreeId, intent.provisionalPageId)
    if (isBlankBrowserUrl(intent.url)) {
      markNewBrowserTabForAddressFocus(intent.provisionalPageId)
    }
    clearPendingFocusIfMatching(intent.provisionalPageId)
    if (
      activeSessionTabIdRef?.current !== tab.id &&
      canAutoFocusCreatedBrowserTab(activeSessionTabIdRef?.current, intent.originActiveTabId)
    ) {
      switchSessionTabRef?.current?.(tab)
    }
  }

  // Reconcile retained delivery-unknown browser.tabCreate intents across reconnects before any retry.
  useEffect(() => {
    const retained = pendingCreateIntentRef.current
    if (
      !retained ||
      retained.worktreeId !== worktreeId ||
      !client ||
      connState !== 'connected' ||
      creatingBrowserLockRef.current
    ) {
      return
    }
    const immediate = findBrowserTabByPageId(sessionTabsRef?.current, retained.provisionalPageId)
    if (immediate) {
      adoptExistingBrowserTab(immediate, retained)
      return
    }
    void fetchSessionTabs()
      .then(() => {
        if (!mountedRef.current || pendingCreateIntentRef.current !== retained) {
          return
        }
        const refreshed = findBrowserTabByPageId(
          sessionTabsRef?.current,
          retained.provisionalPageId
        )
        if (refreshed) {
          adoptExistingBrowserTab(refreshed, retained)
        }
      })
      .catch(() => {})
  }, [client, connState, worktreeId])

  async function handleCreateBrowser(rawUrl = 'about:blank', profileId?: string): Promise<boolean> {
    if (!client || creatingBrowser || creatingBrowserLockRef.current) {
      return false
    }
    if (!binaryScreencastGrantedRef.current) {
      showToast(
        translate('browser.stream.updateApp', 'Update the Orca app to stream browser tabs here.'),
        1800
      )
      return false
    }
    if (browserScreencastSupportedRef.current !== true) {
      showToast(
        translate(
          'session.useContentCreateActions.browserStreamingUnavailable',
          "This host can't stream browser tabs"
        ),
        1600
      )
      return false
    }
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) {
      const message = translate('session.useContentCreateActions.invalidUrl', 'Enter a valid URL')
      setCreateError(message)
      showToast(message, 1400)
      return false
    }

    const retained = matchesPendingBrowserCreateIntent(pendingCreateIntentRef.current, {
      worktreeId,
      url,
      profileId
    })
      ? pendingCreateIntentRef.current
      : null
    const provisionalPageId = retained?.provisionalPageId ?? createBrowserPageId()
    const originActiveTabId = retained
      ? retained.originActiveTabId
      : (activeSessionTabIdRef?.current ?? null)

    creatingBrowserLockRef.current = true
    setCreatingBrowser(true)
    setCreateError('')
    let responseReceived = false
    try {
      if (retained) {
        const existingTab =
          findBrowserTabByPageId(sessionTabsRef?.current, provisionalPageId) ??
          (await fetchSessionTabs().catch(() => {}),
          findBrowserTabByPageId(sessionTabsRef?.current, provisionalPageId))
        if (existingTab) {
          if (mountedRef.current) {
            adoptExistingBrowserTab(existingTab, retained)
          }
          return true
        }
      }

      markPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
      if (canAutoFocusCreatedBrowserTab(activeSessionTabIdRef?.current, originActiveTabId)) {
        armPendingFocus(provisionalPageId, originActiveTabId)
      }
      const response = await sessionBrowserTabCreate.request(
        client,
        {
          worktree: `id:${worktreeId}`,
          url,
          page: provisionalPageId,
          activate: true,
          waitForRegistration: true,
          ...(profileId ? { profileId } : {})
        },
        { timeoutMs: 30_000 }
      )
      responseReceived = true
      if (pendingCreateIntentRef.current?.provisionalPageId === provisionalPageId) {
        pendingCreateIntentRef.current = null
      }
      if (!response.ok) {
        unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
        clearPendingFocusIfMatching(provisionalPageId)
      }
      const created = interpretOrThrowRefusalMessage(
        () => sessionBrowserTabCreate.interpret(response),
        ''
      )
      if (created.browserPageId) {
        if (created.browserPageId !== provisionalPageId) {
          unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
          markPhoneOpenedBrowserPage(worktreeId, created.browserPageId)
        }
      } else {
        unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
      }
      if (!mountedRef.current) {
        return true
      }
      if (created.browserPageId) {
        const createdPageId = created.browserPageId
        if (isBlankBrowserUrl(url)) {
          markNewBrowserTabForAddressFocus(createdPageId)
        }
        const publishedTab = findBrowserTabByPageId(sessionTabsRef?.current, createdPageId)
        const shouldAutoFocus = canAutoFocusCreatedBrowserTab(
          activeSessionTabIdRef?.current,
          originActiveTabId
        )
        if (publishedTab) {
          clearPendingFocusIfMatching(createdPageId)
          if (activeSessionTabIdRef?.current !== publishedTab.id && shouldAutoFocus) {
            switchSessionTabRef?.current?.(publishedTab)
          }
          return true
        }
        if (shouldAutoFocus) {
          armPendingFocus(createdPageId, originActiveTabId)
          scheduleDelayedAction(
            () => clearPendingFocusIfMatching(createdPageId),
            PENDING_BROWSER_FOCUS_TIMEOUT_MS
          )
        } else {
          clearPendingFocusIfMatching(provisionalPageId)
        }
      }
      void fetchSessionTabs()
      scheduleDelayedAction(() => void fetchPendingBrowserSessionTabs(), 400)
      scheduleDelayedAction(() => void fetchPendingBrowserSessionTabs(), 1200)
      return true
    } catch (err) {
      if (!responseReceived && isRpcDeliveryUnknown(err)) {
        pendingCreateIntentRef.current = {
          provisionalPageId,
          worktreeId,
          url,
          profileId,
          originActiveTabId
        }
        if (!canAutoFocusCreatedBrowserTab(activeSessionTabIdRef?.current, originActiveTabId)) {
          clearPendingFocusIfMatching(provisionalPageId)
        }
      } else {
        if (pendingCreateIntentRef.current?.provisionalPageId === provisionalPageId) {
          pendingCreateIntentRef.current = null
        }
        if (!responseReceived) {
          unmarkPhoneOpenedBrowserPage(worktreeId, provisionalPageId)
        }
        clearPendingFocusIfMatching(provisionalPageId)
      }
      if (mountedRef.current) {
        const message =
          err instanceof Error
            ? err.message
            : translate(
                'session.useContentCreateActions.browserCreateFailed',
                'Failed to create browser'
              )
        setCreateError(message)
        showToast(message, 1800)
      }
      return false
    } finally {
      creatingBrowserLockRef.current = false
      if (mountedRef.current) {
        setCreatingBrowser(false)
      }
    }
  }
  handleCreateBrowserRef.current = handleCreateBrowser
  return handleCreateBrowser
}
