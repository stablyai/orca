import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { loadAutomationTargets, type AutomationTargets } from './automation-target-inventory'

export type HeldAutomationTargets = {
  /** Null until read, and while the connection they came over is gone. */
  targets: AutomationTargets | null
  /** Reads them again behind the ones held. */
  refresh: () => void
  /** Keeps a newer read made elsewhere, such as the editor's. */
  keep: (targets: AutomationTargets) => void
}

/** The computer's projects, workspaces and SSH hosts, read once `wanted` and kept for the page's
 *  automations and their editor. */
export function useAutomationTargets(
  client: RpcClient | null,
  wanted: boolean
): HeldAutomationTargets {
  const [held, setHeld] = useState<{
    client: RpcClient
    generation: number | undefined
    targets: AutomationTargets
  } | null>(null)
  const [connection, setConnection] = useState(0)
  const reading = useRef<object | null>(null)
  const keep = useCallback(
    (targets: AutomationTargets) => {
      if (client) {
        // An older read still out must not land over this one.
        reading.current = null
        setHeld({ client, generation: client.getGeneration?.(), targets })
      }
    },
    [client]
  )
  const refresh = useCallback(() => {
    if (!client || reading.current || client.getState() !== 'connected') {
      return
    }
    const read = {}
    reading.current = read
    const generation = client.getGeneration?.()
    void loadAutomationTargets(client)
      .then((targets) => {
        if (reading.current === read && generation === client.getGeneration?.()) {
          setHeld({ client, generation, targets })
        }
      })
      .catch(() => {})
      .finally(() => {
        if (reading.current === read) {
          reading.current = null
        }
      })
  }, [client])
  useEffect(() => {
    const drop = () => {
      reading.current = null
      setHeld(null)
      setConnection((count) => count + 1)
    }
    const stop = client?.onStateChange(drop)
    return () => {
      drop()
      stop?.()
    }
  }, [client])
  const missing = held === null
  useEffect(() => {
    if (wanted && missing) {
      refresh()
    }
  }, [wanted, missing, connection, refresh])
  const current =
    held?.client === client &&
    held?.generation === client?.getGeneration?.() &&
    client?.getState() === 'connected'
  return { targets: current && held ? held.targets : null, refresh, keep }
}
