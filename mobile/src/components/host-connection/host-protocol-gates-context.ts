import { createContext, useContext } from 'react'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'

// Apart from the gate screen so a workspace's client can read capabilities without its UI.
export const HostStatusGatesContext = createContext<HostStatusGates | null>(null)
export const HostProtocolCoveredContext = createContext(false)

/** The gates, or null outside a host route (a screen mounted on its own, as the recorder does). */
export function useOptionalHostProtocolGates(): HostStatusGates | null {
  return useContext(HostStatusGatesContext)
}

/** The gates of the host route this screen sits under. */
export function useHostProtocolGates(): HostStatusGates {
  const gates = useOptionalHostProtocolGates()
  if (!gates) {
    throw new Error('useHostProtocolGates must be used inside <HostProtocolGate>')
  }
  return gates
}
