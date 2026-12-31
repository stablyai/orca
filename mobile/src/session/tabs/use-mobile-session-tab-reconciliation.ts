import type { MobileSessionTabReconciliationScope } from './mobile-session-tab-reconciliation-scope'
import { useEffect, useLayoutEffect, useRef, useCallback, useMemo, useState } from 'react'
import {
  readRuntimeStatusProbe,
  startRuntimeStatusProbe
} from '../../transport/connection/runtime-status-probe'
import { supportsMobileQuickCommands } from '../../terminal/quick-commands/quick-commands'
import { terminalQuickCommandAgentPromptMaxLength } from '#shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import { MOBILE_AI_VAULT_CAPABILITY } from '../../agent-history/agent-history-capability'
import { TERMINAL_QUERY_REPLY_INPUT_RUNTIME_CAPABILITY } from '#shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { PROGRAM_STATUS_RUNTIME_CAPABILITY } from '#shared/program-status/protocol'
import { structuredAgentSessionHostSupport } from '../native-chat/agent-session/mobile-structured-agent-session-host-support'
import { runAcceptedMobileSessionTabsEffects } from './mobile-session-tabs-accepted-effects'
import type { SessionTabsStreamSource } from './mobile-session-tabs-stream-health'
import { useMobileSessionTabsFetchReporting } from './use-mobile-session-tabs-fetch-reporting'
import { useMobileSessionTabsReconciliation } from './use-mobile-session-tabs-reconciliation'
import { PendingTerminalHandleRecoveryContextCache } from '../../terminal/session/inventory/pending-terminal-handle-recovery'
import { hasConnectedTerminalAbsentFromSessionTabs } from '../../terminal/session/inventory/mobile-terminal-records'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { hostListedTabs } from './unlisted-created-tab'
import { withoutSessionTabHostOwnership } from './mobile-session-tab-status-clock'
import { useMobileSessionLastTabs } from './mobile-session-last-tabs'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  mobileBrowserHostSupport,
  NO_MOBILE_BROWSER_HOST_SUPPORT
} from '../../browser/mobile-browser-host-support'

export function useMobileSessionTabReconciliation(scope: MobileSessionTabReconciliationScope) {
  const { hostId, worktreeId } = scope.route
  const { client, clientId, connState } = scope.connection
  const {
    sessionTabsRef,
    setSessionTabs,
    activeSessionTabIdRef,
    appliedSessionTabsRevisionRef,
    appliedSnapshotMarkerRef,
    closedTabTombstonesRef
  } = scope.tabState
  const { terminalsRef } = scope.terminalState
  const {
    orphanedMarkdownTabIdsRef,
    previewChatTabIdRef,
    applySessionTabs,
    hasSenderSyncNeed,
    observeListSenderResult,
    captureListSenderFence,
    noteSenderSyncFailure
  } = scope.tabApplication
  const { setMarkdownDocs } = scope.documents
  const { setShowQuickCommands } = scope.sheets
  const { terminalGestureInputQueuesRef, terminalGestureInputInFlightRef } = scope.gestureQueues
  const { terminalDiagnosticsRef } = scope.streams
  const { pendingBrowserFocusPageIdRef, pendingSelectionRef, switchSessionTabRef } = scope.selection
  const { openingLinkPageId } = scope.creation
  const {
    setBrowserScreencastSupported,
    setBrowserHostSupport,
    setAgentSessionHistorySupported,
    setAgentSessionHostSupport,
    setQuickCommandsSupported,
    setQuickCommandAgentPromptMaxLength
  } = scope.hostFeatures
  const { nativeChatStream } = scope.streamDisplay
  const { fetchTerminals } = scope.terminalList
  const { terminalInventoryRecoveryScope, registerTerminalInventoryRecoveryAction } =
    scope.inventoryRecovery
  const [parkedPendingTerminalContext, setParkedPendingTerminalContext] = useState<string | null>(
    null
  )
  const {
    readLastSessionTabs,
    watchLastSessionTabs,
    rememberLastSessionTabs,
    forgetLastSessionTab,
    terminalLastRows,
    rememberTerminalLastRows,
    forgetClosedTerminalRows
  } = useMobileSessionLastTabs(hostId, worktreeId)
  const consumeAcceptedSessionTabs = useCallback(
    (
      result: SessionTabsResult,
      effectiveTabs: readonly MobileSessionTab[],
      source: SessionTabsStreamSource
    ): void => {
      // Only host-accepted strips; exclude synthetic orphaned draft tabs so discarded drafts never flash on reopen.
      rememberLastSessionTabs(
        hostListedTabs(effectiveTabs, pendingSelectionRef.current).filter(
          (tab) =>
            !orphanedMarkdownTabIdsRef?.current.has(tab.id) &&
            previewChatTabIdRef?.current !== tab.id
        )
      )
      if (hostSnapshotAffirmsWorktreeContents(result)) {
        forgetClosedTerminalRows()
      }
      runAcceptedMobileSessionTabsEffects<MobileSessionTab>({
        effectiveTabs,
        source,
        getPendingBrowserPageId: () => pendingBrowserFocusPageIdRef.current,
        clearPendingBrowserPageId: (pageId) => {
          if (pendingBrowserFocusPageIdRef.current === pageId) {
            pendingBrowserFocusPageIdRef.current = null
          }
        },
        activateBrowserTab: (tab) => switchSessionTabRef.current?.(tab),
        markActiveMarkdownStale: (tabId) => {
          setMarkdownDocs((prev) => {
            const current = prev.get(tabId)
            if (current?.status !== 'ready' || current.isDirty) {
              return prev
            }
            return new Map(prev).set(tabId, { ...current, stale: true })
          })
        }
      })
    },
    [forgetClosedTerminalRows, rememberLastSessionTabs]
  )
  // While creation is in flight, follow the live strip without polling for registration.
  const openingPageRef = useRef(openingLinkPageId)
  useLayoutEffect(() => {
    openingPageRef.current = openingLinkPageId
  }, [openingLinkPageId])
  const hasSessionTabsRecoveryNeed = useCallback(() => {
    const pending = pendingSelectionRef.current
    return (
      (pending?.kind === 'tab' && (pending.retryUntil ?? 0) > Date.now()) ||
      closedTabTombstonesRef.current.size > 0 ||
      (pendingBrowserFocusPageIdRef.current !== null &&
        pendingBrowserFocusPageIdRef.current !== openingPageRef.current) ||
      hasConnectedTerminalAbsentFromSessionTabs(
        terminalsRef.current,
        hostListedTabs(sessionTabsRef.current, pending)
      ) ||
      hasSenderSyncNeed() ||
      // Exhausted/absent chat handles need a fresh tab snapshot to discover the graph reload’s replacement.
      nativeChatStream.hasTabsRecoveryNeed()
    )
  }, [hasSenderSyncNeed, nativeChatStream, pendingSelectionRef])
  // A stream can update inventory during Back verification without superseding a newer list.
  const canApplyConcurrentList = useCallback(
    (result: SessionTabsResult) => {
      const pending = pendingSelectionRef.current
      const marker = appliedSnapshotMarkerRef.current
      if (
        pending?.kind !== 'tab' ||
        !pending.fallbackTabId ||
        (result.publicationEpoch ?? null) !== marker.epoch
      ) {
        return false
      }
      if (result.snapshotVersion < marker.version) {
        // This stream has already passed a list captured after activation. Its next frame can settle Back.
        pending.verifiedStreamEpoch = marker.epoch
        return false
      }
      return true
    },
    [pendingSelectionRef, appliedSnapshotMarkerRef]
  )
  const getSessionTabsApplicationRevision = useCallback(
    () => appliedSessionTabsRevisionRef.current,
    []
  )
  const pendingTerminalRecoveryContextCache = useMemo(
    () => new PendingTerminalHandleRecoveryContextCache(),
    []
  )
  const getPendingTerminalRecoveryContextKey = useCallback(
    () =>
      pendingTerminalRecoveryContextCache.read(
        sessionTabsRef.current,
        activeSessionTabIdRef.current
      ),
    [pendingTerminalRecoveryContextCache, sessionTabsRef, activeSessionTabIdRef]
  )
  const pendingTerminalRecoveryContextKey = getPendingTerminalRecoveryContextKey()
  const sessionTabsFetchReporting = useMobileSessionTabsFetchReporting<SessionTabsResult>({
    worktreeId,
    diagnosticsRef: terminalDiagnosticsRef
  })
  const handleFetchFailed = useCallback(
    (code: string): void => {
      noteSenderSyncFailure()
      sessionTabsFetchReporting.onFetchFailed(code)
    },
    [noteSenderSyncFailure, sessionTabsFetchReporting]
  )
  const handleFetchErrored = useCallback(
    (error: unknown): void => {
      noteSenderSyncFailure()
      sessionTabsFetchReporting.onFetchErrored(error)
    },
    [noteSenderSyncFailure, sessionTabsFetchReporting]
  )
  const {
    fetchSessionTabs,
    ensureSessionTabs,
    fetchPendingBrowserSessionTabs,
    retryPendingTerminalRecovery,
    requestTerminalInventoryRecovery
  } = useMobileSessionTabsReconciliation<SessionTabsResult, MobileSessionTab>({
    client,
    connState,
    worktreeId,
    applySessionTabs,
    consumeAcceptedSessionTabs,
    observeListResult: observeListSenderResult,
    canApplyConcurrentList,
    captureListFence: captureListSenderFence,
    fetchTerminals,
    terminalInventoryRecoveryScopeKey: terminalInventoryRecoveryScope,
    hasRecoveryNeed: hasSessionTabsRecoveryNeed,
    pendingTerminalRecoveryContextKey,
    getPendingTerminalRecoveryContextKey,
    onPendingTerminalRecoveryParked: setParkedPendingTerminalContext,
    getApplicationRevision: getSessionTabsApplicationRevision,
    ...sessionTabsFetchReporting,
    onFetchFailed: handleFetchFailed,
    onFetchErrored: handleFetchErrored
  })

  useEffect(
    () => registerTerminalInventoryRecoveryAction(requestTerminalInventoryRecovery),
    [registerTerminalInventoryRecoveryAction, requestTerminalInventoryRecovery]
  )

  useEffect(() => {
    if (connState === 'connected') {
      return
    }
    for (const queued of terminalGestureInputQueuesRef.current.values()) {
      if (queued.timer) {
        clearTimeout(queued.timer)
      }
    }
    terminalGestureInputQueuesRef.current.clear()
    terminalGestureInputInFlightRef.current.clear()
  }, [connState])

  useEffect(() => {
    if (connState === 'connected') {
      return
    }
    const revoked = withoutSessionTabHostOwnership(sessionTabsRef.current)
    if (revoked !== sessionTabsRef.current) {
      sessionTabsRef.current = revoked
      setSessionTabs(revoked)
    }
  }, [connState, sessionTabsRef, setSessionTabs])

  const hostQueryReplyInputSupportedRef = useRef(false)
  const hostProgramStatusSupportedRef = useRef(false)

  // A reconnect keeps the active editor. Another session or pairing starts fresh.
  useLayoutEffect(
    () => () => setShowQuickCommands(false),
    [client, clientId, hostId, worktreeId, setShowQuickCommands]
  )

  const featuresClientRef = useRef<typeof client>(null)
  useEffect(() => {
    // Another client may reach an older host; the same one keeps its features through a drop, and its next answer corrects them.
    if (featuresClientRef.current !== client || connState === 'auth-failed') {
      setBrowserScreencastSupported(null)
      setBrowserHostSupport(NO_MOBILE_BROWSER_HOST_SUPPORT)
      setAgentSessionHistorySupported(null)
      setAgentSessionHostSupport(null)
      setQuickCommandsSupported(null)
      setQuickCommandAgentPromptMaxLength(null)
    }
    featuresClientRef.current = client
    if (connState === 'auth-failed') {
      setShowQuickCommands(false)
    }
    hostQueryReplyInputSupportedRef.current = false
    hostProgramStatusSupportedRef.current = false
    if (!client || connState !== 'connected') {
      return
    }
    const applyCapabilities = (reported: readonly string[] | null) => {
      const capabilities = reported ?? []
      setBrowserScreencastSupported(capabilities.includes('browser.screencast.v1'))
      setBrowserHostSupport(mobileBrowserHostSupport(capabilities))
      setAgentSessionHistorySupported(capabilities.includes(MOBILE_AI_VAULT_CAPABILITY))
      setAgentSessionHostSupport(structuredAgentSessionHostSupport(capabilities))
      const quickCommands = supportsMobileQuickCommands(capabilities)
      setQuickCommandsSupported(quickCommands)
      if (reported && !quickCommands) {
        setShowQuickCommands(false)
      }
      setQuickCommandAgentPromptMaxLength(terminalQuickCommandAgentPromptMaxLength(capabilities))
      // Older hosts discard inputKind, turning forwarded xterm replies into floor-stealing shell input.
      hostQueryReplyInputSupportedRef.current = capabilities.includes(
        TERMINAL_QUERY_REPLY_INPUT_RUNTIME_CAPABILITY
      )
      hostProgramStatusSupportedRef.current = capabilities.includes(
        PROGRAM_STATUS_RUNTIME_CAPABILITY
      )
    }
    // Seed synchronously from the connection's cached status probe when present to avoid a null-capability flash on route open.
    const cachedCapabilities = readRuntimeStatusProbe(client)?.capabilities
    if (cachedCapabilities) {
      applyCapabilities(cachedCapabilities)
    }
    // Retry status after cutover/timeouts even when connection state never changes or features can remain hidden forever.
    return startRuntimeStatusProbe(client, (status) =>
      applyCapabilities(status ? (status.capabilities ?? []) : null)
    )
  }, [client, connState])
  return {
    readLastSessionTabs,
    watchLastSessionTabs,
    forgetLastSessionTab,
    terminalLastRows,
    rememberTerminalLastRows,
    consumeAcceptedSessionTabs,
    hasSessionTabsRecoveryNeed,
    getSessionTabsApplicationRevision,
    sessionTabsFetchReporting,
    fetchSessionTabs,
    ensureSessionTabs,
    fetchPendingBrowserSessionTabs,
    retryPendingTerminalRecovery,
    requestTerminalInventoryRecovery,
    pendingTerminalRecoveryContextKey,
    parkedPendingTerminalContext,
    hostQueryReplyInputSupportedRef,
    hostProgramStatusSupportedRef
  }
}
