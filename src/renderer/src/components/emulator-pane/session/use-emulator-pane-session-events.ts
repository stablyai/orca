import { useEffect } from 'react'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

export const EMULATOR_LOCAL_SHUTDOWN_EVENT = 'orca:emulator-shutdown'

type UseEmulatorPaneSessionEventsArgs = {
  worktreeId: string
  pane?: string
  liveTargetRef: { current: string | null }
  applySession: (info: EmulatorPaneSession['info'], attached?: boolean) => void
  refreshDevices: (bootedTarget?: string | null) => Promise<SimulatorDeviceRow[]>
  clearSessionAfterShutdown: (deviceTarget?: string | null) => void
}

export function useEmulatorPaneSessionEvents({
  worktreeId,
  pane,
  liveTargetRef,
  applySession,
  refreshDevices,
  clearSessionAfterShutdown
}: UseEmulatorPaneSessionEventsArgs): void {
  useEffect(() => {
    const onAuto = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail as {
        worktreeId?: string
        info?: EmulatorPaneSession['info']
      }
      // Worktree attaches (CLI, agents, the launcher) belong to the primary pane alone.
      if ((detail?.worktreeId && detail.worktreeId !== worktreeId) || pane) {
        return
      }
      if (!detail?.info?.streamUrl && !detail?.info?.wsUrl) {
        return
      }
      applySession(detail.info, true)
      void refreshDevices(detail.info.deviceUdid || detail.info.device)
    }
    window.addEventListener('orca:emulator-auto-attach', onAuto)
    return () => window.removeEventListener('orca:emulator-auto-attach', onAuto)
  }, [applySession, pane, refreshDevices, worktreeId])

  useEffect(() => {
    const onShutdown = (ev: Event): void => {
      const detail: { worktreeId?: string; deviceUdid?: string | null; pane?: string } | undefined =
        ev instanceof CustomEvent ? ev.detail : undefined
      if (detail?.worktreeId && detail.worktreeId !== worktreeId) {
        return
      }
      // Another pane's shutdown clears this one only when it stopped the device shown here.
      const ownBinding = detail?.pane === pane
      const sameDevice = !!detail?.deviceUdid && detail.deviceUdid === liveTargetRef.current
      if (!ownBinding && !sameDevice) {
        return
      }
      clearSessionAfterShutdown(detail?.deviceUdid)
    }
    window.addEventListener(EMULATOR_LOCAL_SHUTDOWN_EVENT, onShutdown)
    return () => window.removeEventListener(EMULATOR_LOCAL_SHUTDOWN_EVENT, onShutdown)
  }, [clearSessionAfterShutdown, liveTargetRef, pane, worktreeId])
}
