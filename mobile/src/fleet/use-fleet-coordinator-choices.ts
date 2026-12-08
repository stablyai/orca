import { useCallback, useEffect, useState } from 'react'
import { loadHosts } from '../host-catalog/host-store'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { readHostStatusReply } from '../query/host-status-query'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** A paired computer that advertises its Fleet. */
export type FleetCoordinatorChoice = { hostId: string; name: string }

/** Every other paired computer, by the name this phone gives it; probe each with
 *  FleetCapabilityProbe and keep those it reports. */
export function usePairedHostChoices(currentHostId: string): FleetCoordinatorChoice[] {
  const [choices, setChoices] = useState<FleetCoordinatorChoice[]>([])
  useEffect(() => {
    let stale = false
    loadHosts().then(
      (hosts) => {
        if (!stale) {
          setChoices(
            hosts
              .filter((host) => host.id !== currentHostId)
              .map((host) => ({ hostId: host.id, name: host.personalName ?? host.name }))
          )
        }
      },
      () => {}
    )
    return () => {
      stale = true
    }
  }, [currentHostId])
  return choices
}

/** The paired computers whose status lists the Fleet capability, and the probes that find them. */
export function useFleetCoordinatorChoices(currentHostId: string): {
  choices: FleetCoordinatorChoice[]
  /** Every other paired computer, each to be probed. */
  all: FleetCoordinatorChoice[]
  report: (hostId: string, fleet: boolean) => void
} {
  const all = usePairedHostChoices(currentHostId)
  const [capable, setCapable] = useState<ReadonlySet<string>>(new Set())
  const report = useCallback((hostId: string, fleet: boolean) => {
    setCapable((prev) => {
      if (prev.has(hostId) === fleet) {
        return prev
      }
      const next = new Set(prev)
      if (fleet) {
        next.add(hostId)
      } else {
        next.delete(hostId)
      }
      return next
    })
  }, [])
  return { choices: all.filter((c) => capable.has(c.hostId)), all, report }
}

/** Asks one paired computer for its status once connected and reports whether its Fleet is on. */
export function FleetCapabilityProbe({
  hostId,
  report
}: {
  hostId: string
  report: (hostId: string, fleet: boolean) => void
}): null {
  const { client, state } = useHostClient(hostId)
  useEffect(() => {
    if (!client || state !== 'connected') {
      return
    }
    let live = true
    readHostStatusReply(client).then(
      (reply) => {
        if (live) {
          const capabilities = readProbedHostCapabilities(reply) ?? []
          report(hostId, capabilities.includes(FLEET_DASHBOARD_RUNTIME_CAPABILITY))
        }
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [client, hostId, report, state])
  return null
}
