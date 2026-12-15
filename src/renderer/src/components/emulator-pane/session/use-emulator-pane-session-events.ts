import { useEffect } from 'react'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

<<<<<<< HEAD
export const EMULATOR_LOCAL_SHUTDOWN_EVENT = 'topo:emulator-shutdown'
=======
/** The pane's own Shut down, or main's word that a CLI shutdown or kill ended the session. */
export const EMULATOR_SESSION_ENDED_EVENT = 'orca:emulator-session-ended'

function readEventDetailField(ev: Event, key: string): unknown {
  const detail: unknown = ev instanceof CustomEvent ? ev.detail : undefined
  return typeof detail === 'object' && detail !== null ? Reflect.get(detail, key) : undefined
}
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

type UseEmulatorPaneSessionEventsArgs = {
  worktreeId: string
  applySession: (info: EmulatorPaneSession['info'], attached?: boolean) => void
  refreshDevices: (bootedTarget?: string | null) => Promise<SimulatorDeviceRow[]>
  clearSessionAfterShutdown: (deviceTarget: string | null, deviceStopped: boolean) => void
}

export function useEmulatorPaneSessionEvents({
  worktreeId,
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
      if (detail?.worktreeId && detail.worktreeId !== worktreeId) {
        return
      }
      if (!detail?.info?.streamUrl && !detail?.info?.wsUrl) {
        return
      }
      applySession(detail.info, true)
      void refreshDevices(detail.info.deviceUdid || detail.info.device)
    }
    window.addEventListener('topo:emulator-auto-attach', onAuto)
    return () => window.removeEventListener('topo:emulator-auto-attach', onAuto)
  }, [applySession, refreshDevices, worktreeId])

  useEffect(() => {
    const onShutdown = (ev: Event): void => {
      const eventWorktreeId = readEventDetailField(ev, 'worktreeId')
      if (eventWorktreeId && eventWorktreeId !== worktreeId) {
        return
      }
      const deviceUdid = readEventDetailField(ev, 'deviceUdid')
      clearSessionAfterShutdown(
        typeof deviceUdid === 'string' ? deviceUdid : null,
        readEventDetailField(ev, 'deviceStopped') !== false
      )
    }
    window.addEventListener(EMULATOR_SESSION_ENDED_EVENT, onShutdown)
    return () => window.removeEventListener(EMULATOR_SESSION_ENDED_EVENT, onShutdown)
  }, [clearSessionAfterShutdown, worktreeId])
}
