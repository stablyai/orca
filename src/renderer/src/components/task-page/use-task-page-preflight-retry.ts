import { useEffect, useEffectEvent } from 'react'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TaskSourceHostAvailability } from './source-selection/task-source-context-summary'

const RETRY_MS = 30_000

export function useTaskPagePreflightRetry(
  availability: readonly TaskSourceHostAvailability[],
  runtimeHostIds: readonly TaskSourceHostAvailability['hostId'][],
  desktopPreflightPending: boolean,
  refreshDesktop: () => Promise<void>,
  refreshRuntime: (hostId: `runtime:${string}`) => Promise<void>
): void {
  const activeRuntimeHosts = new Set(runtimeHostIds)
  const missingRuntimeHosts = new Set<`runtime:${string}`>()
  let missingDesktopCli = false
  for (const { hostId, reason } of availability) {
    if (reason !== 'unavailable-source-tool') {
      continue
    }
    const host = parseExecutionHostId(hostId)
    if (host?.kind !== 'runtime') {
      missingDesktopCli = true
    } else if (activeRuntimeHosts.has(host.id)) {
      missingRuntimeHosts.add(host.id)
    }
  }
  const retryDesktop = missingDesktopCli && !desktopPreflightPending
  const shouldRetry = retryDesktop || missingRuntimeHosts.size > 0
  const retry = useEffectEvent(async () => {
    const pending = [...missingRuntimeHosts].map(refreshRuntime)
    if (retryDesktop) {
      pending.push(refreshDesktop())
    }
    await Promise.all(pending)
  })
  useEffect(() => {
    if (!shouldRetry) {
      return
    }
    return installWindowVisibilityTimeoutPoller({
      // The first check already ran. Give its host cache time to expire.
      run: ({ trigger }) => (trigger === 'install' ? undefined : retry()),
      getDelayMs: () => RETRY_MS,
      cooldownMs: RETRY_MS
    })
  }, [shouldRetry])
}
