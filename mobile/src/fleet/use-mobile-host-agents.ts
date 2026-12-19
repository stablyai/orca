import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  FLEET_HOST_AGENTS_MIN_INTERVAL_MS,
  FLEET_HOST_AGENTS_PS_PARAMS,
  readFleetHostAgents,
  type FleetHostAgents
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-agents'
import { fleetHostAgentsRead } from './fleet-operations'

/** The agents this host's own runtime lists, re-read per revision (the fleet snapshot's time)
 *  at most once per FLEET_HOST_AGENTS_MIN_INTERVAL_MS; null until read or when unreadable. */
export function useMobileHostAgents(
  client: RpcClient | null,
  revision: string | null
): FleetHostAgents | null {
  const [agents, setAgents] = useState<FleetHostAgents | null>(null)
  const lastAt = useRef(0)
  useEffect(() => {
    if (!client) {
      setAgents(null)
      return
    }
    let live = true
    const read = () =>
      fleetHostAgentsRead.request(client, FLEET_HOST_AGENTS_PS_PARAMS).then(
        (reply) => {
          if (live) {
            try {
              setAgents(readFleetHostAgents(fleetHostAgentsRead.interpret(reply)))
            } catch {
              setAgents(null)
            }
          }
        },
        () => {
          if (live) {
            setAgents(null)
          }
        }
      )
    const wait = Math.max(0, lastAt.current + FLEET_HOST_AGENTS_MIN_INTERVAL_MS - Date.now())
    const timer = setTimeout(() => {
      lastAt.current = Date.now()
      read()
    }, wait)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, revision])
  return agents
}
