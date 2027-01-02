import { useEffect, useState } from 'react'
import { loadHosts } from '../host-catalog/host-store'

/** The computer's saved name and address, for labels; the connection knows by itself who it talks to. */
export function useSessionHostDetails(hostId: string) {
  const [hostEndpoint, setHostEndpoint] = useState<string | null>(null)
  const [hostName, setHostName] = useState<string | null>(null)
  useEffect(() => {
    if (!hostId) {
      return
    }
    let stale = false
    void loadHosts().then((hosts) => {
      if (stale) {
        return
      }
      const host = hosts.find((h) => h.id === hostId)
      if (host) {
        setHostEndpoint(host.endpoint)
        setHostName(host.name)
      }
    })
    return () => {
      stale = true
    }
  }, [hostId])
  return { hostEndpoint, hostName }
}
