import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import {
  acceptedEmulatorStreamSession,
  emulatorSessionStartedHere,
  noteEmulatorSessionStopped,
  releaseEmulatorStream
} from '@/lib/simulator/runtime/emulator-runtime-attach'
import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { EMULATOR_SESSION_ENDED_EVENT } from '@/lib/simulator/launch/use-emulator-pane-session-events'
import { SIMULATOR_SHUTTING_DOWN_TAB_LABEL } from '@/lib/simulator/tabs/simulator-tab-label'
import { emulatorShutdownErrorText } from './emulator-pane-error-copy'

type UseEmulatorPaneShutdownArgs = {
  loading: boolean
  mountedRef: RefObject<boolean>
  refreshDevices: () => Promise<unknown[]>
  setError: Dispatch<SetStateAction<string | null>>
  setLoading: Dispatch<SetStateAction<boolean>>
  tabId?: string
  worktreeId: string
}

export function useEmulatorPaneShutdown({
  loading,
  mountedRef,
  refreshDevices,
  setError,
  setLoading,
  tabId,
  worktreeId
}: UseEmulatorPaneShutdownArgs) {
  return useCallback(
    async (deviceTarget?: string) => {
      if (loading) {
        return
      }
      setLoading(true)
      setError(null)
      const previousLabel = tabId && useAppStore.getState().getTab(tabId)?.label
      if (tabId) {
        useAppStore.getState().setTabLabel(tabId, SIMULATOR_SHUTTING_DOWN_TAB_LABEL)
      }
      try {
        const target = emulatorRuntimeTarget(worktreeId)
        const session = acceptedEmulatorStreamSession(worktreeId)
        const started = emulatorSessionStartedHere(worktreeId)
        const res = await callRuntimeRpc<{ deviceUdid?: string } | null>(
          target,
          'emulator.shutdown',
          { ...(deviceTarget ? { device: deviceTarget } : {}), worktree: worktreeId }
        )
        if (started) {
          noteEmulatorSessionStopped(worktreeId, started.generation)
        }
        if (session) {
          releaseEmulatorStream(worktreeId, session)
        }
        const shutdownTarget = res?.deviceUdid || deviceTarget
        window.dispatchEvent(
          new CustomEvent(EMULATOR_SESSION_ENDED_EVENT, {
            detail: { worktreeId, deviceUdid: shutdownTarget }
          })
        )
        void refreshDevices()
      } catch (e: unknown) {
        setError(emulatorShutdownErrorText(e))
        const { getTab, setTabLabel } = useAppStore.getState()
        // A session event may have relabeled the tab meanwhile.
        if (tabId && previousLabel && getTab(tabId)?.label === SIMULATOR_SHUTTING_DOWN_TAB_LABEL) {
          setTabLabel(tabId, previousLabel)
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false)
        }
      }
    },
    [loading, mountedRef, refreshDevices, setError, setLoading, tabId, worktreeId]
  )
}
