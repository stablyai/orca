import { useAppStore } from '@/store/index'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ResumeSleepingAgentSessionsOptions } from '../../agent-session/resume/sleeping-agent-session-launch'
import type { WorktreeAgentActivationOutcome } from './worktree-agent-activation-gate'
import { resolveActivationPtyListScope } from './worktree-activation-pty-inventory'

type Wake = ResumeSleepingAgentSessionsOptions
type Activation = {
  connectionId: string | null
  gate: Promise<WorktreeAgentActivationOutcome>
  wake?: Wake
}

const inFlight = new Map<string, Activation>()
// Inventory requests expire on a host switch. A phone wake belongs to the sleeping
// records instead, so removing or replacing those records also retires the wake.
const wakes = new WeakMap<SleepingAgentSessionRecord, Map<string | null, Wake>>()

function sleepers(worktreeId: string) {
  return sleepingAgentRecordIndex.entries(
    useAppStore.getState().sleepingAgentSessionsByPaneKey,
    worktreeId
  )
}

export function queueWorktreeActivation(
  worktreeId: string,
  run: (
    isCurrent: () => boolean,
    getWake: () => Wake | undefined
  ) => Promise<WorktreeAgentActivationOutcome>,
  mobileWake?: Wake
): Promise<WorktreeAgentActivationOutcome> {
  const inventoryConnection = () =>
    resolveActivationPtyListScope(useAppStore.getState(), worktreeId)?.connectionId
  const connectionId = inventoryConnection()
  if (connectionId === undefined) {
    inFlight.delete(worktreeId)
    return Promise.resolve('blocked')
  }

  const pendingWake = (): Wake | undefined => {
    for (const [, record] of sleepers(worktreeId)) {
      const pending = wakes.get(record)?.get(connectionId)
      if (pending) {
        return pending
      }
    }
    return undefined
  }
  const existing = inFlight.get(worktreeId)
  const prior = pendingWake()
  const wake =
    mobileWake && prior?.skipClaimKeys?.size
      ? {
          ...mobileWake,
          skipClaimKeys: new Set([...prior.skipClaimKeys, ...(mobileWake.skipClaimKeys ?? [])])
        }
      : mobileWake
  if (wake) {
    for (const [, record] of sleepers(worktreeId)) {
      const byHost = wakes.get(record) ?? new Map<string | null, Wake>()
      wakes.set(record, byHost.set(connectionId, wake))
    }
  }
  if (existing?.connectionId === connectionId) {
    existing.wake = wake ?? prior
    return existing.gate
  }

  const desktopStarted = !wake && !prior
  const isCurrent = (): boolean =>
    inFlight.get(worktreeId) === request && inventoryConnection() === connectionId
  const getWake = (): Wake | undefined => {
    const mobile = pendingWake()
    // A phone joining a foreground recovery also needs its mount, not control of selection.
    return mobile && desktopStarted && useAppStore.getState().activeWorktreeId === worktreeId
      ? { ...mobile, suppressNavigation: false }
      : mobile
  }
  const attempt = (): Promise<WorktreeAgentActivationOutcome> =>
    isCurrent() ? run(isCurrent, getWake) : Promise.resolve('blocked')
  const gate = Promise.resolve()
    .then(attempt)
    .then((outcome) => {
      // Only retry a displaced read, once. A newer read on this host already owns recovery.
      if (
        outcome === 'blocked' &&
        request.wake &&
        inFlight.get(worktreeId)?.connectionId !== connectionId &&
        inventoryConnection() === connectionId &&
        pendingWake() === request.wake
      ) {
        inFlight.set(worktreeId, request)
        return attempt()
      }
      return outcome
    })
    .then((outcome) => {
      if (outcome !== 'blocked' && request.wake) {
        for (const [, record] of sleepers(worktreeId)) {
          const byHost = wakes.get(record)
          if (byHost?.get(connectionId) === request.wake) {
            byHost.delete(connectionId)
          }
        }
      }
      return outcome
    })
    .catch((error: unknown) => {
      console.warn('[worktree-activation] recovery failed', error)
      return 'blocked' as const
    })
    .finally(() => {
      if (inFlight.get(worktreeId) === request) {
        inFlight.delete(worktreeId)
      }
    })
  const request: Activation = { connectionId, gate, wake: wake ?? prior }
  inFlight.set(worktreeId, request)
  return gate
}
