import { useCallback } from 'react'
import { useShallow } from '@/store/shallow'
import {
  selectEphemeralVmWorkspaceRuntime,
  selectEphemeralVmWorkspaceWaking
} from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import type { AppState } from '@/store/types'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import {
  selectIsSleepingWorktree,
  subscribeWorktreeSleepFor
} from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { selectWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { subscribeWorktreeActivityFor } from '../activity/worktree-activity-router'

const initialViewState = (view: AppStateView): AppState =>
  typeof view.getInitialState === 'function' ? view.getInitialState() : view.getState()

export function useWorktreeCardSlotState(worktreeId: string) {
  const view = useAppStateView()
  const subscribeActivity = useCallback(
    (listener: () => void) => subscribeWorktreeActivityFor(worktreeId, listener),
    [worktreeId]
  )
  const getActivitySnapshot = useCallback(
    () => selectWorktreeActivityStatus(view.getState(), worktreeId),
    [view, worktreeId]
  )
  const getInitialActivitySnapshot = useCallback(
    () => selectWorktreeActivityStatus(initialViewState(view), worktreeId),
    [view, worktreeId]
  )
  const activity = useAppViewExternalStore(
    subscribeActivity,
    getActivitySnapshot,
    getInitialActivitySnapshot
  )
  const readSleepAndVm = useShallow((state: AppState) => ({
    isSleeping: selectIsSleepingWorktree(state, worktreeId),
    vmRuntime: selectEphemeralVmWorkspaceRuntime(state, worktreeId),
    vmWaking: selectEphemeralVmWorkspaceWaking(state, worktreeId)
  }))
  const subscribeSleepAndVm = useCallback(
    (listener: () => void) => {
      const stopSleep = subscribeWorktreeSleepFor(worktreeId, listener)
      const stopRuntime = subscribeAppStoreEntry(
        'ephemeralVmRuntimesByWorkspaceId',
        worktreeId,
        listener
      )
      const stopWaking = subscribeAppStoreEntry(
        'wakingEphemeralVmWorkspaceIds',
        worktreeId,
        listener
      )
      return () => {
        stopSleep()
        stopRuntime()
        stopWaking()
      }
    },
    [worktreeId]
  )
  const getSleepAndVmSnapshot = useCallback(
    () => readSleepAndVm(view.getState()),
    [readSleepAndVm, view]
  )
  const getInitialSleepAndVmSnapshot = useCallback(
    () => readSleepAndVm(initialViewState(view)),
    [readSleepAndVm, view]
  )
  const { isSleeping, vmRuntime, vmWaking } = useAppViewExternalStore(
    subscribeSleepAndVm,
    getSleepAndVmSnapshot,
    getInitialSleepAndVmSnapshot
  )
  return { activity, isSleeping, vmRuntime, vmWaking }
}
