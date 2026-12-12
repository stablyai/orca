import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import type { EmulatorPaneSession } from './emulator-pane-types'
import {
  EMULATOR_MANUAL_LAUNCH_FAILED_EVENT,
  EMULATOR_MANUAL_LAUNCH_STARTED_EVENT
} from '@/lib/simulator/launch/simulator-launch-coordination'
import { SIMULATOR_DEFAULT_TAB_LABEL } from '@/lib/simulator/tabs/simulator-tab-label'
import { translate } from '@/i18n/i18n'

type UseEmulatorPaneManualLaunchEventsArgs = {
  worktreeId: string
  /** The workspace launcher starts the primary pane's device; extra panes ignore its events. */
  pane?: string
  tabId?: string
  session: EmulatorPaneSession | null
  mountedRef: { current: boolean }
  setLoading: (loading: boolean) => void
  setError: (message: string | null) => void
}

export function useEmulatorPaneManualLaunchEvents({
  worktreeId,
  pane,
  tabId,
  session,
  mountedRef,
  setLoading,
  setError
}: UseEmulatorPaneManualLaunchEventsArgs): void {
  useEffect(() => {
    const onStarted = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail as { worktreeId?: string }
      if ((detail?.worktreeId && detail.worktreeId !== worktreeId) || !mountedRef.current || pane) {
        return
      }
      if (session) {
        return
      }
      setLoading(true)
      setError(null)
      if (tabId) {
        useAppStore.getState().setTabLabel(tabId, 'Starting…')
      }
    }
    window.addEventListener(EMULATOR_MANUAL_LAUNCH_STARTED_EVENT, onStarted)
    return () => window.removeEventListener(EMULATOR_MANUAL_LAUNCH_STARTED_EVENT, onStarted)
  }, [mountedRef, pane, session, setError, setLoading, tabId, worktreeId])

  useEffect(() => {
    const onFailed = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail as { message?: string; worktreeId?: string }
      if ((detail?.worktreeId && detail.worktreeId !== worktreeId) || !mountedRef.current || pane) {
        return
      }
      if (session) {
        return
      }
      setLoading(false)
      const fallbackMessage = translate(
        'auto.components.emulator.pane.manualLaunchFailed',
        'Could not start the emulator.'
      )
      setError(
        !detail?.message || detail.message === 'Could not start the emulator.'
          ? fallbackMessage
          : detail.message
      )
      if (tabId) {
        useAppStore.getState().setTabLabel(tabId, SIMULATOR_DEFAULT_TAB_LABEL)
      }
    }
    window.addEventListener(EMULATOR_MANUAL_LAUNCH_FAILED_EVENT, onFailed)
    return () => window.removeEventListener(EMULATOR_MANUAL_LAUNCH_FAILED_EVENT, onFailed)
  }, [mountedRef, pane, session, setError, setLoading, tabId, worktreeId])
}
