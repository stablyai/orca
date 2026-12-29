import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { errorMessage } from '#shared/errors/error-message'
import { useEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { WorktreeMemory } from '#shared/diagnostics/process-stats-types'
import { parseMemorySnapshotWorktrees } from '#shared/diagnostics/memory-snapshot-worktrees-parse'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const WORKER_MEMORY_REFRESH_MS = 30_000

export type FleetWorkerMemoryState =
  | { kind: 'loading' }
  | { kind: 'sampled'; worktrees: WorktreeMemory[] }
  /** The worker (or its coordinator) runs an Orca too old to report usage by workspace. */
  | { kind: 'old' }
  | { kind: 'error'; message: string }

type Asked = { coordinator: RuntimeClientTarget; host: string }

// An older coordinator has no such method; it may refuse it before dispatch, as forbidden.
function isTooOldToAsk(failure: unknown): boolean {
  if (!failure || typeof failure !== 'object' || !('code' in failure)) {
    return false
  }
  return (
    failure.code === -32601 ||
    failure.code === 'forbidden' ||
    isMethodMissing(failure, HOSTS_BEFORE.v1_4_327)
  )
}

/** A fleet worker's usage by workspace, asked through its coordinator; re-read every 30 s while
 *  the worker stays picked. A re-read snapshot makes new picks; ask again only for another worker. */
export function useFleetWorkerMemory(
  coordinator: RuntimeClientTarget | null,
  host: string | null
): FleetWorkerMemoryState {
  const asked = useMemo<Asked | null>(
    () => (coordinator && host ? { coordinator, host } : null),
    [coordinator, host]
  )
  const [read, setRead] = useState<{ for: Asked | null; state: FleetWorkerMemoryState }>({
    for: null,
    state: { kind: 'loading' }
  })
  useEffect(() => {
    if (!asked) {
      return
    }
    let alive = true
    const ask = async (): Promise<void> => {
      let state: FleetWorkerMemoryState
      try {
        const reply = await callRuntimeRpc(asked.coordinator, 'orchestration.fleetHostMemory', {
          host: asked.host
        })
        const worktrees = parseMemorySnapshotWorktrees(reply)
        state = worktrees ? { kind: 'sampled', worktrees } : { kind: 'old' }
      } catch (failure) {
        state = isTooOldToAsk(failure)
          ? { kind: 'old' }
          : { kind: 'error', message: errorMessage(failure) }
      }
      if (alive) {
        setRead({ for: asked, state })
      }
    }
    void ask()
    const stop = installWindowVisibilityInterval({
      run: () => void ask(),
      intervalMs: WORKER_MEMORY_REFRESH_MS,
      slowWhileUnfocused: true
    })
    return () => {
      alive = false
      stop()
    }
  }, [asked])
  return read.for === asked ? read.state : { kind: 'loading' }
}
