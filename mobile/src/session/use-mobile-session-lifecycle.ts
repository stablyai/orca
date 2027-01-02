import type { MobileSessionGroups } from './mobile-session-groups'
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
  createIosBackgroundResumeTracker,
  recoverActiveTerminalAfterForeground
} from '../terminal/webview/terminal-foreground-recovery'
import {
  loadCustomKeys,
  subscribeStoredCustomKeys
} from '../terminal/key-input/terminal-custom-keys'

export function useMobileSessionLifecycle(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'keyPreferences'
    | 'hostDetails'
    | 'connectionRefs'
    | 'panes'
    | 'streams'
    | 'selection'
    | 'feedback'
    | 'subscriptions'
    | 'terminalSubscriber'
  >
) {
  const shellStorage = useShellStorage()
  const padAvailable = useDirectionPadAvailable()
  const [customKeysLoaded, setCustomKeysLoaded] = useState(false)
  const [accessoryLayoutLoaded, setAccessoryLayoutLoaded] = useState(false)
  const { hostId } = scope.route
  const { connState } = scope.connection
  const {
    customKeys,
    setCustomKeys,
    setVisibleBuiltInIds,
    setDirectionPadEnabled,
    setSmartRailEnabled,
    setToolbarOnLargeScreens,
    setToolbarItemIds
  } = scope.keyPreferences
  const { setHostEndpoint, setHostName } = scope.hostDetails
  const { connStateRef } = scope.connectionRefs
  const { terminalRefs, initializedHandlesRef } = scope.streams
  const { terminalResume, unsubscribeTerminal } = scope.subscriptions
  const { activeHandleRef } = scope.selection
  const { visibleTerminalHandlesRef } = scope.panes
  const { scheduleDelayedAction } = scope.feedback
  const { subscribeToTerminal } = scope.terminalSubscriber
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
                setToolbarOnLargeScreens(layout.toolbarOnLargeScreens === true)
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
    let sawBackground = currentAppStateStatus() === 'background'
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'background') {
        sawBackground = true
        return
      }
      if (s === 'active' && sawBackground) {
        sawBackground = false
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
  useEffect(() => {
    const observeAppState = createIosBackgroundResumeTracker(currentAppStateStatus(), Platform.OS)
    const sub = AppState.addEventListener('change', (nextAppState: AppStateStatus) => {
      if (!observeAppState(nextAppState)) {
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
        initializedHandlesRef,
        terminalResume,
        connStateRef,
        unsubscribeTerminal,
        subscribeToTerminal,
        schedule: scheduleDelayedAction
      })
      pendingForegroundRecoveryRef.current = outcome === 'deferred'
    })
    return () => {
      sub.remove()
    }
  }, [scheduleDelayedAction, subscribeToTerminal, terminalResume, unsubscribeTerminal])

  // Repeat resume recovery after reconnect or an iOS-blanked WebView can remain stale.
  useEffect(() => {
    if (connState !== 'connected' || !pendingForegroundRecoveryRef.current) {
      return
    }
    pendingForegroundRecoveryRef.current = false
    if (AppState.currentState !== 'active') {
      return
    }
    recoverActiveTerminalAfterForeground({
      activeHandleRef,
      visibleTerminalHandlesRef,
      terminalRefs,
      initializedHandlesRef,
      terminalResume,
      connStateRef,
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: scheduleDelayedAction
    })
  }, [connState, scheduleDelayedAction, subscribeToTerminal, terminalResume, unsubscribeTerminal])
  return {
    accessoryPreferencesReady: customKeysLoaded && accessoryLayoutLoaded,
    pendingForegroundRecoveryRef
  }
}
