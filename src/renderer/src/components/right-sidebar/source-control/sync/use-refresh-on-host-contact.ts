import { useEffect } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { hearWslDistroRunning, onWslStatusRanDuringRead } from './wsl-status-refusals'

/** A status read before the runtime host answered (a relaunch) came back empty; read again once it does. */
export function useRefreshOnHostContact(
  executionHostId: string | null | undefined,
  scheduler: { readonly current: { refreshNow: () => void } | null },
  canFetch: { readonly current: boolean },
  worktreeId: string | null | undefined,
  worktreePath: string | null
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
  const local = host?.kind === 'local'
  useEffect(() => {
    if (!local || !worktreeId) {
      return
    }
    const refresh = (): void => {
      if (canFetch.current && isWindowVisible()) {
        scheduler.current?.refreshNow()
      }
    }
    // Only the distro that refused this status re-reads it (maybe started outside Orca).
    const stopListening = subscribeWslDistroRunning((distro) => {
      if (hearWslDistroRunning(worktreeId, worktreePath, distro)) {
        refresh()
      }
    })
    const stopRan = onWslStatusRanDuringRead(worktreeId, refresh)
    return () => {
      stopListening()
      stopRan()
    }
  }, [local, worktreeId, worktreePath, scheduler, canFetch])
}
