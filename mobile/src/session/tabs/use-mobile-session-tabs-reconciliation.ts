import { useCallback, useEffect, useMemo, useRef } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  MobileSessionTabsStreamHealth,
  type SessionTabsStreamSource
} from './mobile-session-tabs-stream-health'
import type { MobileSessionTabsStreamHealthOptions } from './mobile-session-tabs-stream-health-types'
import { PendingTerminalHandleRecoveryBudget } from '../../terminal/session/inventory/pending-terminal-handle-recovery'
import {
  useMobileTerminalInventoryRecovery,
  type MobileTerminalInventoryRefreshOptions
} from '../../terminal/session/inventory/use-mobile-terminal-inventory-recovery'

function subscribeSessionTabsPresence<Result, Tab>(args: {
  client: RpcClient
  controller: MobileSessionTabsStreamHealth<Result, Tab>
  worktreeId: string
  onBegin: () => void
}): () => void {
  let unsubscribe: (() => void) | null = null
  const updatePresence = (active: boolean): void => {
    if (!active) {
      unsubscribe?.()
      unsubscribe = null
      return
    }
    // Already holding: a repeated 'active' must not restart the stream.
    if (unsubscribe) {
      return
    }
    args.onBegin()
    const subscription = args.controller.beginSubscription()
    const stop = args.client.subscribe(
      'session.tabs.subscribe',
      { worktree: `id:${args.worktreeId}` },
      subscription.listener
    )
    unsubscribe = () => {
      subscription.cancel()
      stop()
    }
  }
  // The host counts this stream as the phone viewing the workspace; hold across transient iOS inactive overlays.
  updatePresence(AppState.currentState !== 'background')
  const appStateSubscription = AppState.addEventListener('change', (state) => {
    updatePresence(state !== 'background')
  })
  return () => {
    appStateSubscription.remove()
    unsubscribe?.()
    unsubscribe = null
  }
}

type Params<Result, Tab> = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  applySessionTabs: MobileSessionTabsStreamHealthOptions<Result, Tab>['apply']
  consumeAcceptedSessionTabs: (
    result: Result,
    effectiveTabs: readonly Tab[],
    source: SessionTabsStreamSource
  ) => void
  observeListResult?: (result: Result, listFence?: number) => void
  canApplyConcurrentList?: (result: Result) => boolean
  captureListFence?: () => number
  fetchTerminals: (options?: MobileTerminalInventoryRefreshOptions) => Promise<boolean>
  terminalInventoryRecoveryScopeKey: string
  hasRecoveryNeed: () => boolean
  pendingTerminalRecoveryContextKey?: string | null
  getPendingTerminalRecoveryContextKey?: () => string | null
  onPendingTerminalRecoveryParked?: (contextKey: string | null) => void
  getApplicationRevision?: () => number
  onFetchStarted?: () => void
  onFetchSucceeded?: (result: Result) => void
  onFetchFailed?: (code: string) => void
  onFetchErrored?: (error: unknown) => void
}

type ResultActions = {
  fetchSessionTabs: (source?: 'after-activation') => Promise<void>
  ensureSessionTabs: () => Promise<void>
  fetchPendingBrowserSessionTabs: () => Promise<void>
  retryPendingTerminalRecovery: () => Promise<void>
  requestTerminalInventoryRecovery: () => void
}

const resolved = Promise.resolve()
const RECONCILIATION_INTERVAL_MS = 2000

export function useMobileSessionTabsReconciliation<Result, Tab>({
  client,
  connState,
  worktreeId,
  applySessionTabs,
  consumeAcceptedSessionTabs,
  observeListResult,
  canApplyConcurrentList,
  captureListFence,
  fetchTerminals,
  terminalInventoryRecoveryScopeKey,
  hasRecoveryNeed,
  pendingTerminalRecoveryContextKey,
  getPendingTerminalRecoveryContextKey,
  onPendingTerminalRecoveryParked,
  getApplicationRevision,
  onFetchStarted,
  onFetchSucceeded,
  onFetchFailed,
  onFetchErrored
}: Params<Result, Tab>): ResultActions {
  const pendingTerminalRecoveryBudget = useMemo(() => new PendingTerminalHandleRecoveryBudget(), [])
  const onPendingTerminalRecoveryParkedRef = useRef(onPendingTerminalRecoveryParked)
  // Sync post-commit callbacks in effects so discarded renders cannot leak an unmounted callback.
  useEffect(() => {
    onPendingTerminalRecoveryParkedRef.current = onPendingTerminalRecoveryParked
  })
  const combinedHasRecoveryNeed = useCallback(() => {
    const contextKey = getPendingTerminalRecoveryContextKey?.() ?? null
    pendingTerminalRecoveryBudget.observeContext(contextKey)
    return hasRecoveryNeed() || contextKey !== null
  }, [getPendingTerminalRecoveryContextKey, hasRecoveryNeed, pendingTerminalRecoveryBudget])
  const allowRecoveryPoll = useCallback(() => {
    // Spend the terminal budget even while other needs poll, or the pending terminal never offers Retry.
    const contextKey = getPendingTerminalRecoveryContextKey?.() ?? null
    const attempt = pendingTerminalRecoveryBudget.take(contextKey)
    if (attempt.parked) {
      onPendingTerminalRecoveryParkedRef.current?.(contextKey)
    }
    return attempt.allowed || hasRecoveryNeed()
  }, [getPendingTerminalRecoveryContextKey, hasRecoveryNeed, pendingTerminalRecoveryBudget])
  const resetPendingTerminalRecovery = useCallback(() => {
    pendingTerminalRecoveryBudget.reset()
    onPendingTerminalRecoveryParkedRef.current?.(null)
  }, [pendingTerminalRecoveryBudget])
  useEffect(() => {
    pendingTerminalRecoveryBudget.observeContext(pendingTerminalRecoveryContextKey ?? null)
    onPendingTerminalRecoveryParkedRef.current?.(null)
  }, [pendingTerminalRecoveryBudget, pendingTerminalRecoveryContextKey])
  const controller = useMemo(
    () =>
      client
        ? new MobileSessionTabsStreamHealth<Result, Tab>({
            client,
            scope: `id:${worktreeId}`,
            apply: applySessionTabs,
            consumeAccepted: consumeAcceptedSessionTabs,
            observeListResult,
            canApplyConcurrentList,
            captureListFence,
            hasRecoveryNeed: combinedHasRecoveryNeed,
            allowRecoveryPoll: getPendingTerminalRecoveryContextKey ? allowRecoveryPoll : undefined,
            getApplicationRevision,
            onFetchStarted,
            onFetchSucceeded,
            onFetchFailed: (failure) => onFetchFailed?.(failure.error.code),
            onFetchErrored
          })
        : null,
    [
      applySessionTabs,
      client,
      consumeAcceptedSessionTabs,
      observeListResult,
      canApplyConcurrentList,
      captureListFence,
      getApplicationRevision,
      allowRecoveryPoll,
      combinedHasRecoveryNeed,
      getPendingTerminalRecoveryContextKey,
      onFetchErrored,
      onFetchFailed,
      onFetchStarted,
      onFetchSucceeded,
      worktreeId
    ]
  )

  const {
    activateTerminalInventoryRecovery,
    isCertifiedTerminalSweepDue,
    refreshTerminalInventory,
    requestTerminalInventoryRecovery,
    resetCertifiedTerminalSweep,
    resumePendingTerminalInventoryRecovery,
    suspendTerminalInventoryRecovery
  } = useMobileTerminalInventoryRecovery({
    client,
    connState,
    fetchTerminals,
    scopeKey: terminalInventoryRecoveryScopeKey
  })

  useEffect(
    () => () => {
      suspendTerminalInventoryRecovery(true)
      controller?.dispose()
    },
    [controller, suspendTerminalInventoryRecovery]
  )

  useFocusEffect(
    useCallback(() => {
      if (!client || !controller || connState !== 'connected') {
        return
      }
      return subscribeSessionTabsPresence({
        client,
        controller,
        worktreeId,
        onBegin: resetPendingTerminalRecovery
      })
    }, [client, connState, controller, resetPendingTerminalRecovery, worktreeId])
  )

  useFocusEffect(
    useCallback(() => {
      if (!controller || connState !== 'connected') {
        suspendTerminalInventoryRecovery(true)
        return
      }
      activateTerminalInventoryRecovery()
      resetCertifiedTerminalSweep()
      const refresh = (forceTabs: boolean): void => {
        if (AppState.currentState === 'background') {
          suspendTerminalInventoryRecovery(true)
          controller.setReconciliationActive(false)
          return
        }
        activateTerminalInventoryRecovery()
        controller.setReconciliationActive(true)
        const tabsRequest = forceTabs ? controller.requestReconciliation() : controller.poll()
        const now = Date.now()
        // Healthy streams own tab liveness; retain slow inventory polling only for stale handles/metadata.
        if (forceTabs || tabsRequest !== null || isCertifiedTerminalSweepDue(now)) {
          void refreshTerminalInventory()
        }
        resumePendingTerminalInventoryRecovery()
      }
      let sawBackground = AppState.currentState === 'background'
      const appStateSubscription = AppState.addEventListener('change', (state) => {
        if (state === 'background') {
          sawBackground = true
          suspendTerminalInventoryRecovery(true)
          controller.setReconciliationActive(false)
          return
        }
        if (state === 'active' && sawBackground) {
          sawBackground = false
          activateTerminalInventoryRecovery()
          resetPendingTerminalRecovery()
          refresh(true)
        }
      })
      const interval = setInterval(() => refresh(false), RECONCILIATION_INTERVAL_MS)
      resetPendingTerminalRecovery()
      refresh(true)
      return () => {
        suspendTerminalInventoryRecovery(true)
        controller.setReconciliationActive(false)
        clearInterval(interval)
        appStateSubscription.remove()
      }
    }, [
      activateTerminalInventoryRecovery,
      connState,
      controller,
      isCertifiedTerminalSweepDue,
      refreshTerminalInventory,
      resetPendingTerminalRecovery,
      resetCertifiedTerminalSweep,
      resumePendingTerminalInventoryRecovery,
      suspendTerminalInventoryRecovery
    ])
  )

  return {
    fetchSessionTabs: useCallback(
      (source) => controller?.requestReconciliation(source) ?? resolved,
      [controller]
    ),
    ensureSessionTabs: useCallback(
      () => controller?.ensureReconciliation() ?? resolved,
      [controller]
    ),
    fetchPendingBrowserSessionTabs: useCallback(
      () => controller?.requestPendingRecovery() ?? resolved,
      [controller]
    ),
    retryPendingTerminalRecovery: useCallback(() => {
      resetPendingTerminalRecovery()
      return controller?.retryReconciliation() ?? resolved
    }, [controller, resetPendingTerminalRecovery]),
    requestTerminalInventoryRecovery
  }
}
