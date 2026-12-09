import { useEffect } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { hearWslDistroRunning, watchWslStatusRefusals } from './wsl-status-refusals'

type StatusScheduler = { readonly current: { refreshNow: () => void } | null }

/** A status read before the runtime host answered (a relaunch) came back empty; read again once it does. */
export function useRefreshOnHostContact(
  executionHostId: string | null | undefined,
  scheduler: StatusScheduler,
  canFetch: { readonly current: boolean }
): void {
  const host = parseExecutionHostId(executionHostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  useEffect(() => {
    if (!environmentId) {
      return
    }
    return subscribeRuntimeHostContactRegained(environmentId, () => {
      if (canFetch.current && isWindowVisible()) {
        scheduler.current?.refreshNow()
      }
    })
  }, [environmentId, scheduler, canFetch])
}

/** Re-reads a status a stopped WSL distro refused once that distro runs (maybe started outside Orca). */
export function useWslStatusRecovery(
  worktreeId: string | null | undefined,
  scheduler: StatusScheduler,
  canFetch: { readonly current: boolean }
): void {
  useEffect(() => {
    if (!worktreeId) {
      return
    }
    const refresh = (): void => {
      if (canFetch.current && isWindowVisible()) {
        scheduler.current?.refreshNow()
      }
    }
    // Only the distro that refused this status re-reads it, never every observed worktree.
    const stopListening = subscribeWslDistroRunning((distro) => {
      if (hearWslDistroRunning(worktreeId, distro)) {
        refresh()
      }
    })
    const stopWatching = watchWslStatusRefusals(worktreeId, refresh)
    return () => {
      stopListening()
      stopWatching()
    }
  }, [worktreeId, scheduler, canFetch])
}
