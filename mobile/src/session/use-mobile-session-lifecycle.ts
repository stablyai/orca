import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { useDirectionPadAvailable } from '../layout/use-shell-side-rail'
import { settleSessionPreferenceRead } from './session-preference-read'
import { useEffect, useRef, useCallback, useMemo, useState } from 'react'
import { recomputeOn } from '../hooks/recompute-on'
import { AppState, type AppStateStatus, Platform } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { currentAppStateStatus } from '../platform/app-state-status'
import { loadHosts } from '../host-catalog/host-store'
import { loadTerminalAccessoryLayout } from '../terminal/key-input/terminal-accessory-layout'
import {
  recoverActiveTerminalAfterForeground,
  retryPendingTerminalForegroundRecovery,
  shouldRecoverTerminalOnAppStateChange,
  TERMINAL_SUBSCRIBE_REPLAY_END_CAPABILITY
} from '../terminal/webview/terminal-foreground-recovery'
import { readRuntimeStatusProbe } from '../transport/connection/runtime-status-probe'
import {
  loadCustomKeys,
  subscribeStoredCustomKeys
} from '../terminal/key-input/terminal-custom-keys'
import type { MobileSessionTabReconciliationModel } from './tabs/use-mobile-session-tab-reconciliation'

export function useMobileSessionLifecycle(scope: MobileSessionTabReconciliationModel) {
  const shellStorage = useShellStorage()
  const padAvailable = useDirectionPadAvailable()
  const [customKeysLoaded, setCustomKeysLoaded] = useState(false)
  const [accessoryLayoutLoaded, setAccessoryLayoutLoaded] = useState(false)
  const {
    hostId,
    connState,
    customKeys,
    setCustomKeys,
    setVisibleBuiltInIds,
    setDirectionPadEnabled,
    setSmartRailEnabled,
    setToolbarItemIds,
    setHostEndpoint,
    setHostName,
    connStateRef,
    clientRef,
    terminalRefs,
    terminalUnsubsRef,
    initializedHandlesRef,
    terminalResume,
    terminalRecoveryCoordinator,
    routeScopeRef,
    hostTerminalReplayEndSupportedRef,
    terminalDiagnosticsRef,
    activeHandleRef,
    visibleTerminalHandlesRef,
    scheduleDelayedAction,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
  // Shared-client authentication owns identity; this host read supplies only connection hints.
  useEffect(() => {
    if (!hostId) {
      return
    }
    let stale = false
    void loadHosts().then((hosts) => {
      if (stale) {
        return
      }
      const host = hosts.find((h) => h.id === hostId)
      if (host) {
        setHostEndpoint(host.endpoint)
        setHostName(host.name)
      }
    })
    return () => {
      stale = true
    }
  }, [hostId])

  const customKeysRef = useRef(customKeys)
  useEffect(() => {
    customKeysRef.current = customKeys
  }, [customKeys])
  const customKeysReadRevisionRef = useRef(0)
  const refreshCustomKeys = useMemo(
    () =>
      recomputeOn([shellStorage], () => () => {
        const revision = ++customKeysReadRevisionRef.current
        const keysAtStart = customKeysRef.current
        void settleSessionPreferenceRead(loadCustomKeys(keysAtStart)).then((keys) => {
          if (customKeysReadRevisionRef.current === revision) {
            if (keys && customKeysRef.current === keysAtStart) {
              setCustomKeys(keys)
            }
            setCustomKeysLoaded(true)
          }
        })
        return () => {
          if (customKeysReadRevisionRef.current === revision) {
            customKeysReadRevisionRef.current += 1
          }
        }
      }),
    [shellStorage]
  )

  useEffect(
    () =>
      subscribeStoredCustomKeys((keys) => {
        // An accepted write is at least as new as any read still in flight.
        customKeysReadRevisionRef.current += 1
        customKeysRef.current = keys
        setCustomKeys(keys)
        setCustomKeysLoaded(true)
      }),
    []
  )

  const layoutReadRevisionRef = useRef(0)
  const refreshAccessoryLayout = useMemo(
    () =>
      recomputeOn([shellStorage], () => () => {
        const revision = ++layoutReadRevisionRef.current
        void settleSessionPreferenceRead(loadTerminalAccessoryLayout(padAvailable)).then(
          (layout) => {
            if (layoutReadRevisionRef.current === revision) {
              if (layout) {
                setVisibleBuiltInIds(layout.visibleBuiltInIds)
                setDirectionPadEnabled(layout.directionPadEnabled !== false)
                setSmartRailEnabled(layout.smartRail === true)
                setToolbarItemIds(layout.toolbarItemIds)
              }
              setAccessoryLayoutLoaded(true)
            }
          }
        )
        return () => {
          if (layoutReadRevisionRef.current === revision) {
            layoutReadRevisionRef.current += 1
          }
        }
      }),
    [padAvailable, shellStorage]
  )

  useFocusEffect(
    useCallback(() => {
      const releaseKeys = refreshCustomKeys()
      const releaseLayout = refreshAccessoryLayout()
      return () => {
        releaseKeys()
        releaseLayout()
      }
    }, [refreshAccessoryLayout, refreshCustomKeys])
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'active') {
        refreshCustomKeys()
        refreshAccessoryLayout()
      }
    })
    return () => {
      customKeysReadRevisionRef.current += 1
      layoutReadRevisionRef.current += 1
      sub.remove()
    }
  }, [refreshAccessoryLayout, refreshCustomKeys])

  const pendingForegroundRecoveryRef = useRef(false)
  const readReplayEndSupport = useCallback(() => {
    const probed = clientRef.current
      ? readRuntimeStatusProbe(clientRef.current)?.capabilities?.includes(
          TERMINAL_SUBSCRIBE_REPLAY_END_CAPABILITY
        )
      : undefined
    return probed ?? hostTerminalReplayEndSupportedRef.current
  }, [clientRef, hostTerminalReplayEndSupportedRef])

  useEffect(() => {
    let previousAppState: AppStateStatus | null = currentAppStateStatus()
    const sub = AppState.addEventListener('change', (nextAppState: AppStateStatus) => {
      const shouldRecover = shouldRecoverTerminalOnAppStateChange(
        previousAppState,
        nextAppState,
        Platform.OS
      )
      previousAppState = nextAppState
      if (!shouldRecover) {
        return
      }
      for (const terminalRef of terminalRefs.current.values()) {
        terminalRef.prepareForForegroundRecovery()
      }
      // WKWebView can resume blank without ready; clear the latch so init waits for a fresh pong.
      const outcome = recoverActiveTerminalAfterForeground({
        activeHandleRef,
        visibleTerminalHandlesRef,
        terminalRefs,
        terminalUnsubsRef,
        initializedHandlesRef,
        terminalResume,
        connStateRef,
        unsubscribeTerminal,
        subscribeToTerminal,
        schedule: scheduleDelayedAction,
        routeScope: routeScopeRef.current,
        hostReplayEndSupported: readReplayEndSupport(),
        coordinator: terminalRecoveryCoordinator,
        diagnostics: terminalDiagnosticsRef.current
      })
      pendingForegroundRecoveryRef.current =
        outcome === 'deferred' ||
        terminalRecoveryCoordinator.hasPendingIntents(routeScopeRef.current)
    })
    return () => {
      sub.remove()
    }
  }, [
    readReplayEndSupport,
    scheduleDelayedAction,
    subscribeToTerminal,
    terminalRecoveryCoordinator,
    terminalResume,
    unsubscribeTerminal
  ])

  // Deterministically retry pending per-handle recovery intents on reconnect (including drops between schedule and subscribe).
  useEffect(() => {
    const routeScope = routeScopeRef.current
    const hasPending =
      pendingForegroundRecoveryRef.current ||
      terminalRecoveryCoordinator.hasPendingIntents(routeScope)
    if (connState !== 'connected' || !hasPending) {
      return
    }
    if (AppState.currentState && AppState.currentState !== 'active') {
      return
    }
    const retried = retryPendingTerminalForegroundRecovery({
      activeHandleRef,
      visibleTerminalHandlesRef,
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef,
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: scheduleDelayedAction,
      routeScope,
      hostReplayEndSupported: readReplayEndSupport(),
      coordinator: terminalRecoveryCoordinator,
      diagnostics: terminalDiagnosticsRef.current
    })
    if (!retried && pendingForegroundRecoveryRef.current) {
      pendingForegroundRecoveryRef.current = false
      recoverActiveTerminalAfterForeground({
        activeHandleRef,
        visibleTerminalHandlesRef,
        terminalRefs,
        terminalUnsubsRef,
        initializedHandlesRef,
        terminalResume,
        connStateRef,
        unsubscribeTerminal,
        subscribeToTerminal,
        schedule: scheduleDelayedAction,
        routeScope,
        hostReplayEndSupported: readReplayEndSupport(),
        coordinator: terminalRecoveryCoordinator,
        diagnostics: terminalDiagnosticsRef.current
      })
    }
    pendingForegroundRecoveryRef.current = terminalRecoveryCoordinator.hasPendingIntents(routeScope)
  }, [
    connState,
    readReplayEndSupport,
    scheduleDelayedAction,
    subscribeToTerminal,
    terminalRecoveryCoordinator,
    terminalResume,
    unsubscribeTerminal
  ])
  return {
    accessoryPreferencesReady: customKeysLoaded && accessoryLayoutLoaded,
    pendingForegroundRecoveryRef
  }
}

export type MobileSessionLifecycleModel = MobileSessionTabReconciliationModel &
  ReturnType<typeof useMobileSessionLifecycle>
