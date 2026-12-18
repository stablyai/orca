import { releaseEmulatorStream } from '@/lib/simulator/runtime/emulator-runtime-attach'
import { emulatorDisconnectedText } from './emulator-pane-error-copy'
import { useEffect, useCallback, type RefObject, type Dispatch, type SetStateAction } from 'react'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

/** The pane's own Shut down, or main's word that a CLI shutdown or kill ended the session. */
export const EMULATOR_SESSION_ENDED_EVENT = 'orca:emulator-session-ended'

function readEventDetailField(ev: Event, key: string): unknown {
  const detail: unknown = ev instanceof CustomEvent ? ev.detail : undefined
  return typeof detail === 'object' && detail !== null ? Reflect.get(detail, key) : undefined
}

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
    window.addEventListener('orca:emulator-auto-attach', onAuto)
    return () => window.removeEventListener('orca:emulator-auto-attach', onAuto)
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

export function useEmulatorStreamLost(
  worktreeId: string,
  liveTargetRef: RefObject<string | null>,
  setSession: Dispatch<SetStateAction<EmulatorPaneSession | null>>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  return useCallback(
    (message?: string) => {
      releaseEmulatorStream(worktreeId)
      setError(message || emulatorDisconnectedText())
      liveTargetRef.current = null
      setSession((s) => s && { ...s, attached: false })
    },
    [worktreeId, liveTargetRef, setError, setSession]
  )
}
