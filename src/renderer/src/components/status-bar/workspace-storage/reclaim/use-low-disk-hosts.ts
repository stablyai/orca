import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isLowDisk } from '../../../../../../shared/workspace-disk-space/space-reclaim-classify'
import { readHostUsage } from '../../host-usage/host-usage-reading'
import { usageHostTarget } from '../../host-usage/host-usage-active-host'

// Disks fill over hours; a slow poll keeps paired servers' usage reports cheap.
const LOCAL_POLL_MS = 60_000
const REMOTE_POLL_MS = 5 * 60_000
const STATUS_TIMEOUT_MS = 5_000

export type LowDiskHost = { hostId: ExecutionHostId; freeMib: number; totalMib: number | null }

async function readLowDisk(hostId: ExecutionHostId): Promise<LowDiskHost | null> {
  const target = usageHostTarget(hostId)
  if (!target) {
    return null
  }
  const status = await callRuntimeRpc<unknown>(
    target,
    'status.get',
    { resources: true },
    {
      timeoutMs: STATUS_TIMEOUT_MS,
      background: true,
      suppressFeatureInteraction: true,
      reuseRecentCompatibilityFailure: true
    }
  ).catch(() => null)
  const resources = readHostUsage(status)?.resources
  if (!resources || !isLowDisk(resources.diskFreeMib, resources.diskTotalMib)) {
    return null
  }
  return {
    hostId,
    freeMib: resources.diskFreeMib ?? 0,
    totalMib: resources.diskTotalMib ?? null
  }
}

/** Hosts (this computer and paired servers) whose worktree volume is low on free space. */
export function useLowDiskHosts(): LowDiskHost[] {
  const environmentIds = useAppStoreFields(
    ['runtimeEnvironments'],
    useShallow((s) => s.runtimeEnvironments.map((env) => env.id))
  )
  const hostIds = useMemo<ExecutionHostId[]>(
    () => [LOCAL_EXECUTION_HOST_ID, ...environmentIds.map(toRuntimeExecutionHostId)],
    [environmentIds]
  )
  const [lows, setLows] = useState<Map<ExecutionHostId, LowDiskHost>>(new Map())

  useEffect(() => {
    let cancelled = false
    const update = (hostId: ExecutionHostId, low: LowDiskHost | null): void => {
      if (cancelled) {
        return
      }
      setLows((current) => {
        if (!low && !current.has(hostId)) {
          return current
        }
        const next = new Map(current)
        if (low) {
          next.set(hostId, low)
        } else {
          next.delete(hostId)
        }
        return next
      })
    }
    const stops = hostIds.map((hostId) =>
      installWindowVisibilityInterval({
        run: () => void readLowDisk(hostId).then((low) => update(hostId, low)),
        intervalMs: hostId === LOCAL_EXECUTION_HOST_ID ? LOCAL_POLL_MS : REMOTE_POLL_MS,
        jitterOnVisible: true,
        slowWhileUnfocused: true
      })
    )
    return () => {
      cancelled = true
      for (const stop of stops) {
        stop()
      }
    }
  }, [hostIds])

  return useMemo(
    () => hostIds.flatMap((hostId) => (lows.has(hostId) ? [lows.get(hostId)!] : [])),
    [hostIds, lows]
  )
}
