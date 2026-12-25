import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function orphanProjectActionHostId(
  hosts: ReadonlyMap<ExecutionHostId, readonly string[]> | undefined
): ExecutionHostId | undefined {
  return hosts?.size === 1 ? hosts.keys().next().value : undefined
}
