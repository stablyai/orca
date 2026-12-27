import { useEmulatorDeviceInventory } from '../devices/use-emulator-device-inventory'
import { useConfiguredDefaultEmulatorUdid } from './use-configured-default-emulator-udid'
import { supportsEmulatorOpeningPreferences } from '@/lib/simulator/launch/emulator-opening-preferences-capability'
import { useCallback, useEffect, useRef, useState } from 'react'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { assertEmulatorDeviceShownHere } from '@/lib/simulator/runtime/emulator-runtime-attach'
import { useAppStore } from '@/store/index'
import {
  deviceLabel,
  simulatorPreviewStreamUrl,
  type EmulatorPaneSession,
  type UseEmulatorPaneSessionArgs
} from '@/lib/simulator/runtime/emulator-pane-types'
import { markSimulatorDeviceShutdown, runningAvdName } from '../devices/emulator-device-state'
import { useSimulatorLaunchHandoff } from './use-simulator-launch-handoff'
import { useEmulatorPaneControls } from './use-emulator-pane-controls'
import { useEmulatorPaneSessionEvents } from '@/lib/simulator/launch/use-emulator-pane-session-events'
import { isManualSimulatorLaunchPending } from '@/lib/simulator/launch/simulator-launch-coordination'
import { shutdownManagedSimulatorIfNoPane } from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'
import { buildPrelaunchedEmulatorSessionState } from './emulator-prelaunched-session'
import { useEmulatorPaneManualLaunchEvents } from './use-emulator-pane-manual-launch-events'
import { buildEmulatorPaneSessionView } from './emulator-pane-session-view'
import { attachPaneDevice, survivesRefusal } from './emulator-attach-target'
import { useEmulatorPaneLifecycle } from './use-emulator-pane-lifecycle'
import { useEmulatorPaneShutdown } from './use-emulator-pane-shutdown'
import { emulatorStartErrorText, noEmulatorDevicesError } from './emulator-pane-error-copy'
import {
  SIMULATOR_DEFAULT_TAB_LABEL,
  SIMULATOR_STARTING_TAB_LABEL,
  formatSimulatorTabLabel
} from '@/lib/simulator/tabs/simulator-tab-label'
import { useTranslate } from '@/i18n/use-translate'

function labelTab(tabId: string | undefined, label: string): void {
  if (tabId) {
    useAppStore.getState().setTabLabel(tabId, label)
  }
}

export function useEmulatorPaneSession({
  worktreeId,
  tabId,
  autoAttachOnMount
}: UseEmulatorPaneSessionArgs) {
  const t = useTranslate()
  const configuredDefaultUdid = useConfiguredDefaultEmulatorUdid(worktreeId)
  const { prelaunchedSession, requestedChoice } = useSimulatorLaunchHandoff(worktreeId)
  const prelaunchedState = buildPrelaunchedEmulatorSessionState(
    prelaunchedSession,
    configuredDefaultUdid
  )
  const [selectedUdid, setSelectedUdid] = useState<string | null>(prelaunchedState.selectedUdid)
  const [session, setSession] = useState<EmulatorPaneSession | null>(prelaunchedState.session)
  const [loading, setLoading] = useState(
    !prelaunchedState.session && isManualSimulatorLaunchPending(worktreeId)
  )
  const [selectionRequired, setSelectionRequired] = useState(requestedChoice)
  const attachRequestRef = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [streamKey, setStreamKey] = useState<string | null>(prelaunchedState.streamKey)
  const mountedRef = useRef(true)
  const liveTargetRef = useRef<string | null>(prelaunchedState.liveTarget)
  /** Undoes a device switch while the host still runs the old device. */
  const undoSwitchRef = useRef<(() => void) | null>(null)
  const {
    devices,
    setDevices,
    refreshDevices,
    refreshingDevices,
    deviceRefreshErrorRef,
    markDeviceBooted
  } = useEmulatorDeviceInventory(worktreeId, mountedRef, setError)
  const suppressAutoAttachRef = useRef(requestedChoice !== null)
  const refreshStreamKey = useCallback(() => setStreamKey(String(Date.now())), [])
  const {
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    resetVisualOrientation
  } = useEmulatorPaneControls(worktreeId, session?.info?.deviceUdid, refreshStreamKey)

  const applySession = useCallback(
    (info: EmulatorPaneSession['info'], attached = true, list = devices, requested?: string) => {
      if (!mountedRef.current) {
        return
      }
      undoSwitchRef.current = null
      const target = info?.deviceUdid || info?.device
      const rows = attached ? markDeviceBooted(list, target, requested) : list
      if (attached && target && target !== liveTargetRef.current) {
        resetVisualOrientation()
      }
      const row = rows.find((d) => d.udid === target || d.name === target)
      const displayName = row?.name || deviceLabel(info)
      const enriched = { ...info, displayName, state: attached ? 'Booted' : info?.state }
      setSession({ attached, info: enriched })
      liveTargetRef.current = attached ? target || null : null
      setLoading(false)
      if (attached) {
        setSelectionRequired(null)
        suppressAutoAttachRef.current = false
      }
      setError(null)
      if (attached && simulatorPreviewStreamUrl(enriched)) {
        setStreamKey(String(Date.now()))
      }
      if (info?.deviceUdid || info?.device) {
        setSelectedUdid(info.deviceUdid || info.device || null)
      }
      labelTab(tabId, displayName)
    },
    [devices, markDeviceBooted, resetVisualOrientation, tabId]
  )

  const clearSessionAfterShutdown = useCallback(
    (deviceTarget: string | null, deviceStopped: boolean) => {
      if (!mountedRef.current) {
        return
      }
      const target =
        deviceTarget || session?.info?.deviceUdid || session?.info?.device || selectedUdid
      // Main and the pane both report the pane's Shut down; the second report finds it already cleared.
      const endsShownDevice = session !== null || selectedUdid === target
      // A killed helper leaves its device booted.
      const stopped = deviceStopped ? target : null
      const avdName = endsShownDevice ? runningAvdName(devices, stopped) : undefined
      setDevices((current) => markSimulatorDeviceShutdown(current, stopped, avdName))
      setSelectedUdid((selected) => (avdName && selected === target ? avdName : selected))
      setSession(null)
      liveTargetRef.current = null
      undoSwitchRef.current = null
      suppressAutoAttachRef.current = true
      setStreamKey(null)
      resetVisualOrientation()
      setError(null)
      if (tabId && endsShownDevice) {
        const row = devices.find((device) => device.udid === target || device.name === target)
        useAppStore.getState().setTabLabel(tabId, row?.name || SIMULATOR_DEFAULT_TAB_LABEL)
      }
    },
    [devices, resetVisualOrientation, selectedUdid, session, setDevices, tabId]
  )

  // Unlike iOS MJPEG, a dead Android stream never reconnects itself; show it disconnected so Connect restarts it.
  const markStreamLost = useCallback(() => {
    liveTargetRef.current = null
    setSession((s) => s && { ...s, attached: false })
  }, [])

  /** Resolves true once the pane shows the device it asked for. */
  const attach = useCallback(
    async (deviceTarget?: string, automatic = false): Promise<boolean> => {
      if (loading) {
        return false
      }
      const request = ++attachRequestRef.current
      suppressAutoAttachRef.current = false
      setSelectionRequired(null)
      setLoading(true)
      setError(null)
      labelTab(tabId, SIMULATOR_STARTING_TAB_LABEL)
      let requestedTarget: string | undefined
      try {
        const list = devices.length === 0 ? await refreshDevices() : devices
        if (list.length === 0 && deviceRefreshErrorRef.current) {
          throw deviceRefreshErrorRef.current
        }
        const runtimeTarget = emulatorRuntimeTarget(worktreeId)
        const supportsPreferences = await supportsEmulatorOpeningPreferences(runtimeTarget)
        if (request !== attachRequestRef.current) {
          return false
        }
        if (!supportsPreferences && list.length === 0 && !deviceTarget && !configuredDefaultUdid) {
          throw noEmulatorDevicesError()
        }
        const target =
          deviceTarget ||
          (!automatic ? (selectedUdid ?? configuredDefaultUdid ?? undefined) : undefined)
        requestedTarget = target
        assertEmulatorDeviceShownHere(runtimeTarget, list, target)
        if (target) {
          setSelectedUdid(target)
        }
        if (target !== liveTargetRef.current) {
          const live = session?.info
          const survives = survivesRefusal(runtimeTarget, target, live, liveTargetRef.current)
          setSession(null)
          setStreamKey(null)
          liveTargetRef.current = null
          const restoreOrientation = resetVisualOrientation()
          const undoSwitch = (): void => {
            applySession(live, true, list)
            restoreOrientation()
          }
          undoSwitchRef.current = survives ? undoSwitch : null
        }
        const res = await attachPaneDevice({
          worktreeId,
          runtimeTarget,
          devices: list,
          target,
          supportsPreferences,
          onRetarget: setSelectedUdid,
          onFailed: () => (undoSwitchRef.current = null)
        })
        if (request !== attachRequestRef.current) {
          return false
        }
        if (!mountedRef.current) {
          // Attach may finish after unmount cleanup ran before the session was registered.
          await shutdownManagedSimulatorIfNoPane(worktreeId, tabId)
          return false
        }
        if (res.selectionRequired) {
          setSelectedUdid(null)
          labelTab(tabId, SIMULATOR_DEFAULT_TAB_LABEL)
          undoSwitchRef.current?.()
          suppressAutoAttachRef.current = true
          setSelectionRequired(res.selectionRequired)
          return false
        }
        const attached = !!res?.attached
        const bootedTarget = res?.info?.deviceUdid || res?.info?.device || target
        applySession(res?.info, attached, list, target)
        if (attached) {
          void refreshDevices(bootedTarget)
        }
        return attached
      } catch (e: unknown) {
        if (request !== attachRequestRef.current) {
          return false
        }
        if (requestedTarget && liveTargetRef.current === requestedTarget) {
          return false
        }
        // Prevent mount auto-attach from erasing actionable setup errors.
        suppressAutoAttachRef.current = true
        setError(emulatorStartErrorText(e))
        // A refused device leaves the live one on screen, so selection and Shut down stay on it.
        setSelectedUdid((selected) => liveTargetRef.current ?? selected)
        const label = liveTargetRef.current ? session?.info?.displayName : undefined
        labelTab(tabId, label ?? SIMULATOR_DEFAULT_TAB_LABEL)
        return false
      } finally {
        if (mountedRef.current && request === attachRequestRef.current) {
          setLoading(false)
        }
      }
    },
    [
      applySession,
      deviceRefreshErrorRef,
      configuredDefaultUdid,
      devices,
      loading,
      refreshDevices,
      resetVisualOrientation,
      selectedUdid,
      session,
      tabId,
      worktreeId
    ]
  )

  if (!selectedUdid && configuredDefaultUdid) {
    setSelectedUdid(configuredDefaultUdid)
  }

  const shutdown = useEmulatorPaneShutdown({
    loading,
    mountedRef,
    refreshDevices,
    setError,
    setLoading,
    tabId,
    worktreeId
  })

  useEmulatorPaneLifecycle({ mountedRef, refreshDevices, tabId, worktreeId })

  useEffect(() => {
    if (!autoAttachOnMount || session || loading || suppressAutoAttachRef.current) {
      return
    }
    void attach(undefined, true)
  }, [attach, autoAttachOnMount, loading, session])

  useEmulatorPaneSessionEvents({
    worktreeId,
    applySession,
    refreshDevices,
    clearSessionAfterShutdown
  })

  useEmulatorPaneManualLaunchEvents({
    worktreeId,
    tabId,
    session,
    mountedRef,
    setLoading,
    setError
  })

  const view = buildEmulatorPaneSessionView({ devices, selectedUdid, session })

  return {
    ...view,
    devices,
    selectedUdid,
    setSelectedUdid,
    loading,
    refreshDevices,
    refreshingDevices,
    error,
    selectionRequired,
    asksForDevice: requestedChoice !== null,
    attach,
    markStreamLost,
    shutdown,
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    displayName: formatSimulatorTabLabel(view.displayName, t),
    streamKey: streamKey ?? undefined
  }
}
