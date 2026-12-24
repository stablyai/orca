import { getRuntimeEnvironmentTransportGeneration } from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'

type Repair = { version: string; generation: number }
const repairs = new Map<string, Repair>()
const key = (path: string, id: string) => JSON.stringify([path, id])

export function recordOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  repairs.set(key(path, id), repair)
}

export function currentOrcadUpdateTransportRepair(
  path: string,
  id: string,
  version: string | null
) {
  const repair = repairs.get(key(path, id))
  return repair &&
    repair.version === version &&
    repair.generation === getRuntimeEnvironmentTransportGeneration(id)
    ? repair
    : undefined
}

export function finishOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  if (repairs.get(key(path, id)) === repair) {
    repairs.delete(key(path, id))
  }
}
