import { useEffect, useRef } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { wslStatusRefusals, type WslReadRefusals } from './wsl-status-refusals'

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
  useWslRefusalRecovery(wslStatusRefusals, worktreeId, () => {
    if (canFetch.current && isWindowVisible()) {
      scheduler.current?.refreshNow()
    }
  })
}

/** Runs `reread` once the WSL distro that refused this worktree's read (of one kind) runs. */
export function useWslRefusalRecovery(
  refusals: WslReadRefusals,
  worktreeId: string | null | undefined,
  reread: () => void
): void {
  const rereadRef = useRef(reread)
  // Kept current from an effect, not render; the subscription below outlives renders.
  useEffect(() => {
    rereadRef.current = reread
  })
  useEffect(() => {
    if (!worktreeId) {
      return
    }
    const refresh = (): void => rereadRef.current()
    // Only the distro that refused this read re-reads it, never every observed worktree.
    const stopListening = subscribeWslDistroRunning((distro) => {
      if (refusals.hear(worktreeId, distro)) {
        refresh()
      }
    })
    const stopWatching = refusals.watch(worktreeId, refresh)
    return () => {
      stopListening()
      stopWatching()
    }
  }, [refusals, worktreeId])
}
