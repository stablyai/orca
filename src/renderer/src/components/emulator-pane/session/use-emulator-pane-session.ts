import { useEmulatorDeviceInventory } from '../devices/use-emulator-device-inventory'
import { useConfiguredDefaultEmulatorUdid } from './use-configured-default-emulator-udid'
import { supportsEmulatorOpeningPreferences } from '@/lib/simulator/launch/emulator-opening-preferences-capability'
import { useCallback, useEffect, useRef, useState } from 'react'
import { pairedAndroidRoute } from '@/lib/simulator/runtime/paired-android-project'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import {
  assertEmulatorDeviceShownHere,
  attachEmulatorOnRuntime
} from '@/lib/simulator/runtime/emulator-runtime-attach'
import { setEmulatorTabLabel } from './set-emulator-tab-label'
import {
  deviceLabel,
  simulatorPreviewStreamUrl,
  type EmulatorPaneAttachResult,
  type EmulatorPaneSession,
  type UseEmulatorPaneSessionArgs
} from './emulator-pane-types'
import { markSimulatorDeviceShutdown, runningAvdName } from '../devices/emulator-device-state'
import { useSimulatorLaunchHandoff } from './use-simulator-launch-handoff'
import { useEmulatorPaneControls } from './use-emulator-pane-controls'
import {
  useEmulatorPaneSessionEvents,
  useEmulatorStreamLost
} from './use-emulator-pane-session-events'
import { isManualSimulatorLaunchPending } from '@/lib/simulator/launch/simulator-launch-coordination'
import { shutdownManagedSimulatorIfNoPane } from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'
import { buildPrelaunchedEmulatorSessionState } from './emulator-prelaunched-session'
import { useEmulatorPaneManualLaunchEvents } from './use-emulator-pane-manual-launch-events'
import { buildEmulatorPaneSessionView } from './emulator-pane-session-view'
import { attachWithAvdFallback } from './emulator-attach-target'
import { useEmulatorPaneLifecycle } from './use-emulator-pane-lifecycle'
import { useEmulatorPaneShutdown } from './use-emulator-pane-shutdown'
import { emulatorStartErrorText, noEmulatorDevicesError } from './emulator-pane-error-copy'
import {
  SIMULATOR_DEFAULT_TAB_LABEL,
  formatSimulatorTabLabel
} from '@/lib/simulator/tabs/simulator-tab-label'
import { useTranslate } from '@/i18n/use-translate'

export function useEmulatorPaneSession({
  worktreeId,
  tabId,
  autoAttachOnMount
}: UseEmulatorPaneSessionArgs) {
  const t = useTranslate()
  const configuredDefaultUdid = useConfiguredDefaultEmulatorUdid(worktreeId)
  const { prelaunchedSession, requestedChoice } = useSimulatorLaunchHandoff(worktreeId)
  const initial = buildPrelaunchedEmulatorSessionState(prelaunchedSession, configuredDefaultUdid)
  const [selectedUdid, setSelectedUdid] = useState<string | null>(initial.selectedUdid)
  const [session, setSession] = useState<EmulatorPaneSession | null>(initial.session)
  const [loading, setLoading] = useState(
    !initial.session && isManualSimulatorLaunchPending(worktreeId)
  )
  const [selectionRequired, setSelectionRequired] = useState(requestedChoice)
  const attachRequestRef = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [streamKey, setStreamKey] = useState<string | null>(initial.streamKey)
  const mountedRef = useRef(true)
  const liveTargetRef = useRef<string | null>(initial.liveTarget)
  const inventory = useEmulatorDeviceInventory(worktreeId, mountedRef, setError)
  const { devices, setDevices, deviceRefreshErrorRef, markDeviceBooted } = inventory
  const { refreshDevices: refreshWorkspace } = inventory
  const suppressAutoAttachRef = useRef(requestedChoice !== null)
  const refreshStreamKey = useCallback(() => setStreamKey(String(Date.now())), [])
  const {
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    resetVisualOrientation
  } = useEmulatorPaneControls(worktreeId, refreshStreamKey, session?.info?.deviceUdid)

  const applySession = useCallback(
    (info: EmulatorPaneSession['info'], attached = true, list = devices, requested?: string) => {
      if (!mountedRef.current) {
        return
      }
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
      setEmulatorTabLabel(tabId, displayName)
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
      suppressAutoAttachRef.current = true
      setStreamKey(null)
      resetVisualOrientation()
      setError(null)
      if (tabId && endsShownDevice) {
        const row = devices.find((device) => device.udid === target || device.name === target)
        setEmulatorTabLabel(tabId, row?.name || SIMULATOR_DEFAULT_TAB_LABEL)
      }
    },
    [devices, resetVisualOrientation, selectedUdid, session, setDevices, tabId]
  )

  const markStreamLost = useEmulatorStreamLost(worktreeId, liveTargetRef, setSession, setError)

  /** Resolves true once the pane shows the device it asked for. */
  const attach = useCallback(
    async (deviceTarget?: string, automatic = false): Promise<boolean> => {
      const paired = pairedAndroidRoute(deviceTarget)
      if (loading) {
        return false
      }
      const request = ++attachRequestRef.current
      suppressAutoAttachRef.current = false
      setSelectionRequired(null)
      setLoading(true)
      setError(null)
      setEmulatorTabLabel(tabId, 'Starting…')
      const refreshDevices = paired ? async () => devices : refreshWorkspace
      let requestedTarget: string | undefined
      try {
        const list = devices.length === 0 ? await refreshDevices() : devices
        if (!paired && list.length === 0 && deviceRefreshErrorRef.current) {
          throw deviceRefreshErrorRef.current
        }
        const runtimeTarget = emulatorRuntimeTarget(worktreeId)
        const supportsPreferences =
          !paired && (await supportsEmulatorOpeningPreferences(runtimeTarget))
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
        if (!paired) {
          await assertEmulatorDeviceShownHere(runtimeTarget, list, target)
        }
        if (request !== attachRequestRef.current) {
          return false
        }
        if (target) {
          setSelectedUdid(target)
        }
        if (target !== liveTargetRef.current) {
          setSession(null)
          setStreamKey(null)
          liveTargetRef.current = null
          resetVisualOrientation()
        }
        const res = await attachWithAvdFallback(list, target, setSelectedUdid, (device) =>
          attachEmulatorOnRuntime<EmulatorPaneAttachResult>(
            worktreeId,
            {
              ...(device ? { device } : {}),
              ...(supportsPreferences ? { userInitiated: true } : {}),
              focus: false
            },
            runtimeTarget
          )
        )
        if (request !== attachRequestRef.current) {
          return false
        }
        if (!mountedRef.current) {
          // Attach may finish after unmount cleanup ran before the session was registered.
          await shutdownManagedSimulatorIfNoPane(worktreeId, tabId)
          return false
        }
        if (res.selectionRequired) {
          suppressAutoAttachRef.current = true
          setSelectionRequired(res.selectionRequired)
          setSelectedUdid(null)
          setEmulatorTabLabel(tabId, SIMULATOR_DEFAULT_TAB_LABEL)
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
        setEmulatorTabLabel(tabId, label ?? SIMULATOR_DEFAULT_TAB_LABEL)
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
      refreshWorkspace,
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

  const { refreshDevices } = inventory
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
    refreshDevices,
    devices,
    selectedUdid,
    loading,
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
