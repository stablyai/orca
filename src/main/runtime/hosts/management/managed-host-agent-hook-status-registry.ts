/** Desktop main registers a managed-host hook status reader for runtime RPC; standalone orcad leaves it unset. */
import type { ManagedHostAgentHookStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

export type ManagedHostAgentHookStatusReader = () => Promise<ManagedHostAgentHookStatus[]>

let registered: ManagedHostAgentHookStatusReader | null = null

export function registerManagedHostAgentHookStatusReader(
  reader: ManagedHostAgentHookStatusReader | null
): void {
  registered = reader
}

export function getManagedHostAgentHookStatusReader(): ManagedHostAgentHookStatusReader | null {
  return registered
}
