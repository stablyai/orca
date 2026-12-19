import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  applySwarmStreamEvent,
  isSwarmMethodNotFound,
  isSwarmStreamEnd,
  isSwarmStreamEvent,
  SWARM_DEFAULT_TAIL
} from './swarm-rpc-client'

const FALLBACK_POLL_MS = 3_000

export type SwarmBoardOwnership = {
  gen: number
  obs: number
  readId: number
  inFlightGen: number | null
  refreshId: number
}

export function createSwarmBoardOwnership(): SwarmBoardOwnership {
  return { gen: 0, obs: 0, readId: 0, inFlightGen: null, refreshId: 0 }
}

export function startSwarmBoardSubscription(args: {
  runtimeTarget: RuntimeClientTarget
  target: SwarmTarget
  generation: number
  ownership: SwarmBoardOwnership
  isUnsupported: () => boolean
  markUnsupported: () => void
  getSnapshot: () => SwarmSnapshot | null
  commitSnapshot: (next: SwarmSnapshot | null) => void
  setError: (error: string | null) => void
  setIsLoading: (loading: boolean) => void
  readOnce: (forceFull: boolean, generation: number, coalesce?: boolean) => Promise<void>
}): () => void {
  let cancelled = false
  let unsubscribe: (() => void) | null = null
  let stopFallbackPoll: (() => void) | null = null

  const isCurrent = (): boolean => !cancelled && args.ownership.gen === args.generation

  const startFallbackPolling = (): void => {
    if (!isCurrent() || args.isUnsupported() || stopFallbackPoll !== null) {
      return
    }
    const fallbackLoadId = ++args.ownership.refreshId
    void args.readOnce(true, args.generation).finally(() => {
      if (isCurrent() && args.ownership.refreshId === fallbackLoadId) {
        args.setIsLoading(false)
      }
    })
    stopFallbackPoll = installWindowVisibilityInterval({
      intervalMs: FALLBACK_POLL_MS,
      slowWhileUnfocused: true,
      run: () =>
        isCurrent() && !args.isUnsupported() && void args.readOnce(false, args.generation, true),
      runOnVisible: () =>
        isCurrent() && !args.isUnsupported() && void args.readOnce(true, args.generation, true)
    })
  }

  const handleUnavailable = (err: unknown): void => {
    if (!isCurrent()) {
      return
    }
    if (isSwarmMethodNotFound(err)) {
      args.ownership.obs += 1
      args.markUnsupported()
      args.commitSnapshot(null)
      args.setError(null)
      args.setIsLoading(false)
      return
    }
    startFallbackPolling()
  }

  args.setIsLoading(true)
  void subscribeRuntimeRpc(
    args.runtimeTarget,
    'antigravitySwarm.subscribe',
    { target: args.target, tail: SWARM_DEFAULT_TAIL },
    {
      onEvent: (raw) => {
        if (!isCurrent()) {
          return
        }
        if (isSwarmStreamEnd(raw)) {
          startFallbackPolling()
          return
        }
        if (!isSwarmStreamEvent(raw)) {
          return
        }
        args.ownership.obs += 1
        args.setIsLoading(false)
        applySwarmStreamEvent(raw, args.getSnapshot(), args.commitSnapshot, args.setError, () => {
          void args.readOnce(true, args.generation)
        })
        if (raw.type === 'error' && raw.reason === 'unavailable') {
          startFallbackPolling()
        }
      },
      onError: handleUnavailable,
      onClose: () => isCurrent() && !args.isUnsupported() && startFallbackPolling()
    }
  )
    .then((handle) => {
      if (!isCurrent()) {
        handle.unsubscribe()
      } else {
        unsubscribe = handle.unsubscribe
      }
    })
    .catch(handleUnavailable)

  return () => {
    cancelled = true
    args.ownership.gen += 1
    args.ownership.inFlightGen = null
    stopFallbackPoll?.()
    unsubscribe?.()
  }
}
