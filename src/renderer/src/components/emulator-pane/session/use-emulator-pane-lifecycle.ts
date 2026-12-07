import { useEffect } from 'react'
import {
  cancelPendingEmulatorPaneBindingShutdown,
  cancelPendingSimulatorPaneShutdown,
  scheduleEmulatorPaneBindingShutdown,
  scheduleSimulatorPaneManagedShutdown
} from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'
import type { SimulatorDeviceRow } from './emulator-pane-types'

type UseEmulatorPaneLifecycleArgs = {
  mountedRef: { current: boolean }
  refreshDevices: () => Promise<SimulatorDeviceRow[]>
  tabId?: string
  worktreeId: string
  pane?: string
}

export function useEmulatorPaneLifecycle({
  mountedRef,
  refreshDevices,
  tabId,
  worktreeId,
  pane
}: UseEmulatorPaneLifecycleArgs): void {
  useEffect(() => {
    mountedRef.current = true
    if (pane) {
      cancelPendingEmulatorPaneBindingShutdown(pane)
    } else {
      cancelPendingSimulatorPaneShutdown(worktreeId)
    }
    void refreshDevices()
    return () => {
      mountedRef.current = false
      if (pane) {
        scheduleEmulatorPaneBindingShutdown(worktreeId, pane)
      } else {
        scheduleSimulatorPaneManagedShutdown(worktreeId, tabId)
      }
    }
  }, [mountedRef, pane, refreshDevices, tabId, worktreeId])
}
