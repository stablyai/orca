import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useAppStore } from '@/store/index'
import type { EmulatorSelectionRequired } from '../../../../../shared/emulator/emulator-opening-preferences'
import {
  deviceLabel,
  simulatorPreviewStreamUrl,
  type EmulatorPaneSession,
  type SimulatorDeviceRow
} from './emulator-pane-types'

type UseEmulatorPaneApplySessionArgs = {
  mountedRef: RefObject<boolean>
  liveTargetRef: RefObject<string | null>
  suppressAutoAttachRef: RefObject<boolean>
  devices: SimulatorDeviceRow[]
  markDeviceBooted: (rows: SimulatorDeviceRow[], target?: string | null) => SimulatorDeviceRow[]
  resetVisualOrientation: () => void
  setSession: Dispatch<SetStateAction<EmulatorPaneSession | null>>
  setLoading: Dispatch<SetStateAction<boolean>>
  setSelectionRequired: Dispatch<SetStateAction<EmulatorSelectionRequired | null>>
  setError: Dispatch<SetStateAction<string | null>>
  setStreamKey: Dispatch<SetStateAction<string | null>>
  setSelectedUdid: Dispatch<SetStateAction<string | null>>
  tabId?: string
}

/** Shows an attached (or refused) session in the pane and names its tab after the device. */
export function useEmulatorPaneApplySession({
  mountedRef,
  liveTargetRef,
  suppressAutoAttachRef,
  devices,
  markDeviceBooted,
  resetVisualOrientation,
  setSession,
  setLoading,
  setSelectionRequired,
  setError,
  setStreamKey,
  setSelectedUdid,
  tabId
}: UseEmulatorPaneApplySessionArgs) {
  return useCallback(
    (
      info: EmulatorPaneSession['info'],
      attached = true,
      deviceRows = devices,
      requested?: string
    ) => {
      if (!mountedRef.current) {
        return
      }
      const target = info?.deviceUdid || info?.device
      const rows = attached ? markDeviceBooted(deviceRows, target) : deviceRows
      if (attached && target && target !== liveTargetRef.current) {
        resetVisualOrientation()
      }
      // A booted AVD reports its serial; its row is still named by the AVD that was asked for.
      const row =
        rows.find((d) => d.udid === target || d.name === target) ??
        rows.find((d) => requested && (d.udid === requested || d.name === requested))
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
      if (tabId) {
        useAppStore.getState().setTabLabel(tabId, displayName)
      }
    },
    [
      devices,
      liveTargetRef,
      markDeviceBooted,
      mountedRef,
      resetVisualOrientation,
      setError,
      setLoading,
      setSelectedUdid,
      setSelectionRequired,
      setSession,
      setStreamKey,
      suppressAutoAttachRef,
      tabId
    ]
  )
}
