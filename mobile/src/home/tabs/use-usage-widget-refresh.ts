import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import {
  nextUsageRefreshStep,
  type PendingUsageRefresh,
  type UsageRefreshRequest
} from './usage-widget-refresh-request'

/** Serves the usage widget's tap: shows its desktop, then refreshes once connected. Returns the
 * picker's handler, since picking another desktop cancels the tap. */
export function useUsageWidgetRefresh(input: {
  request: UsageRefreshRequest
  catalog: readonly HostCatalogEntry[]
  catalogAuthoritative: boolean
  hosts: readonly HostProfile[]
  shownHostId: string | null
  connected: boolean
  pick: (hostId: string) => void
  refresh: () => Promise<void>
}): (hostId: string) => void {
  const { request, catalog, catalogAuthoritative, hosts, shownHostId, connected, pick, refresh } =
    input
  const handledRequest = useRef(0)
  const pending = useRef<PendingUsageRefresh | null>(null)
  // Until a catalog read succeeds, an empty list doesn't prove the widget's desktop was unpaired.
  const pairedHostIds = useMemo(
    () => (catalogAuthoritative ? catalog.map((entry) => entry.id) : null),
    [catalog, catalogAuthoritative]
  )
  const selectableHostIds = useMemo(() => hosts.map((entry) => entry.id), [hosts])
  useEffect(() => {
    if (request.id > handledRequest.current) {
      handledRequest.current = request.id
      pending.current = { hostId: request.hostId, picked: false }
    }
    if (!pending.current) {
      return
    }
    const step = nextUsageRefreshStep(pending.current, {
      pairedHostIds,
      selectableHostIds,
      shownHostId,
      connected
    })
    pending.current = step.pending
    if (step.pick) {
      pick(step.pick)
    }
    if (step.refresh) {
      void refresh()
    }
  }, [request, pairedHostIds, selectableHostIds, shownHostId, connected, pick, refresh])
  return useCallback(
    (hostId: string) => {
      pending.current = null
      pick(hostId)
    },
    [pick]
  )
}
