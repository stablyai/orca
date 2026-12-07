import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useAppStore } from '@/store/index'
import { SIMULATOR_DEFAULT_TAB_LABEL } from '@/lib/simulator/tabs/simulator-tab-label'
import { markSimulatorDeviceShutdown } from '../devices/emulator-device-state'
import { rememberPaneDevice } from './emulator-pane-binding-session'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

type UseEmulatorPaneClearSessionArgs = {
  mountedRef: RefObject<boolean>
  liveTargetRef: RefObject<string | null>
  suppressAutoAttachRef: RefObject<boolean>
  session: EmulatorPaneSession | null
  selectedUdid: string | null
  devices: SimulatorDeviceRow[]
  setDevices: Dispatch<SetStateAction<SimulatorDeviceRow[]>>
  setSession: Dispatch<SetStateAction<EmulatorPaneSession | null>>
  setStreamKey: Dispatch<SetStateAction<string | null>>
  setError: Dispatch<SetStateAction<string | null>>
  resetVisualOrientation: () => void
  tabId?: string
  pane?: string
}

/** Shows the pane disconnected after its device shut down. */
export function useEmulatorPaneClearSession({
  mountedRef,
  liveTargetRef,
  suppressAutoAttachRef,
  session,
  selectedUdid,
  devices,
  setDevices,
  setSession,
  setStreamKey,
  setError,
  resetVisualOrientation,
  tabId,
  pane
}: UseEmulatorPaneClearSessionArgs) {
  return useCallback(
    (deviceTarget?: string | null) => {
      if (!mountedRef.current) {
        return
      }
      const target =
        deviceTarget || session?.info?.deviceUdid || session?.info?.device || selectedUdid
      setDevices((current) => markSimulatorDeviceShutdown(current, target))
      setSession(null)
      liveTargetRef.current = null
      rememberPaneDevice(pane, null)
      suppressAutoAttachRef.current = true
      setStreamKey(null)
      resetVisualOrientation()
      setError(null)
      if (tabId) {
        const row = devices.find((device) => device.udid === target || device.name === target)
        useAppStore.getState().setTabLabel(tabId, row?.name || SIMULATOR_DEFAULT_TAB_LABEL)
      }
    },
    [
      devices,
      liveTargetRef,
      mountedRef,
      pane,
      resetVisualOrientation,
      selectedUdid,
      session,
      setDevices,
      setError,
      setSession,
      setStreamKey,
      suppressAutoAttachRef,
      tabId
    ]
  )
}
