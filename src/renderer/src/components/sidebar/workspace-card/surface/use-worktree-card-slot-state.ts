import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import {
  selectEphemeralVmWorkspaceRuntime,
  selectEphemeralVmWorkspaceWaking
} from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  selectIsSleepingWorktree,
  WORKTREE_SLEEP_FIELDS
} from '@/lib/workspace/sleep/use-worktree-sleep-state'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  selectWorktreeActivityStatus,
  selectWorktreeCompletedState,
  subscribeWorktreeActivity
} from '../activity/use-worktree-activity-status'

const sleepAndVmFields = [
  ...WORKTREE_SLEEP_FIELDS,
  'ephemeralVmRuntimesByWorkspaceId',
  'wakingEphemeralVmWorkspaceIds'
] as const
type SleepAndVmInputs = Pick<AppState, (typeof sleepAndVmFields)[number]>

type Listener = () => void
type Subscribe = (listener: Listener) => () => void

// Virtualized cards turn over together. Keep the field subscriptions until the last card leaves.
function shareCardSubscription(subscribe: Subscribe): Subscribe {
  const cards = new Set<Listener>()
  let stop: (() => void) | undefined

  function notify(): void {
    for (const card of Array.from(cards)) {
      if (!cards.has(card)) {
        continue
      }
      try {
        card()
      } catch (error) {
        console.error('Worktree status observer failed', error)
      }
    }
  }

  return (listener) => {
    const card = () => listener()
    cards.add(card)
    stop ??= subscribe(notify)
    return () => {
      if (cards.delete(card) && cards.size === 0) {
        stop?.()
        stop = undefined
      }
    }
  }
}

const subscribeActivity = shareCardSubscription(subscribeWorktreeActivity)
const subscribeSleepAndVm = shareCardSubscription((update) =>
  subscribeAppStoreKeys(sleepAndVmFields, update)
)

export function useWorktreeCardSlotState(
  worktreeId: string,
  options: {
    hostId?: ExecutionHostId
    isMainWorktree?: boolean
    linkedPrState?: string | null
    createdAt?: number
    instanceId?: string
  } = {}
) {
  const { hostId, isMainWorktree, linkedPrState, createdAt, instanceId } = options
  // The sidebar follows live activity even while the workspace view retains a snapshot.
  const activity = useSyncExternalStore(
    subscribeActivity,
    () => selectWorktreeActivityStatus(useAppStore.getState(), worktreeId, hostId),
    () => selectWorktreeActivityStatus(useAppStore.getInitialState(), worktreeId, hostId)
  )
  const isCompleted = useSyncExternalStore(
    subscribeActivity,
    () =>
      selectWorktreeCompletedState(useAppStore.getState(), worktreeId, {
        hostId,
        isMainWorktree,
        linkedPrState,
        createdAt,
        instanceId
      }),
    () => false
  )
  const readSleepAndVm = useShallow((state: SleepAndVmInputs) => ({
    isSleeping: selectIsSleepingWorktree(state, worktreeId),
    vmRuntime: selectEphemeralVmWorkspaceRuntime(state, worktreeId),
    vmWaking: selectEphemeralVmWorkspaceWaking(state, worktreeId)
  }))
  const { isSleeping, vmRuntime, vmWaking } = useSyncExternalStore(
    subscribeSleepAndVm,
    () => readSleepAndVm(useAppStore.getState()),
    () => readSleepAndVm(useAppStore.getInitialState())
  )
  return { activity, isCompleted, isSleeping, vmRuntime, vmWaking }
}
