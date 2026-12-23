import { errorMessage } from '../../../shared/errors/error-message'
import { getRuntimeEnvironmentTransportGeneration } from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'

// Keep retry evidence across readiness and pairing failures in the desktop that owns the transport.
type TransportRepair = {
  generation: number
  browserRetirements: readonly (() => Promise<void>)[]
}
export type PrepareOrcadUpdateTransportRepair = (environmentId: string) => () => void
export class OrcadUpdateForwardingError extends Error {
  constructor(
    version: string,
    cause: unknown,
    readonly repair: TransportRepair | undefined
  ) {
    super(
      `Server ${version} is active, but SSH forwarding could not be restored. Retry the update to repair the connection. ${errorMessage(cause)}`,
      { cause }
    )
  }
}

export async function retireOrcadUpdateBrowserRoutes(repair: TransportRepair): Promise<void> {
  for (const result of await Promise.allSettled(
    repair.browserRetirements.map((retire) => retire())
  )) {
    if (result.status === 'rejected') {
      console.warn('[managed-orcad] Browser route retirement failed:', result.reason)
    }
  }
}

const repairs = new Map<string, TransportRepair>()
const key = (userDataPath: string, environmentId: string) =>
  JSON.stringify([userDataPath, environmentId])

export function noteOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string,
  generation: number,
  retireBrowserRoutes?: () => Promise<void>
): void {
  const id = key(userDataPath, environmentId)
  const previous = repairs.get(id)
  repairs.set(id, {
    generation,
    browserRetirements: [
      ...(previous?.browserRetirements ?? []),
      ...(retireBrowserRoutes ? [retireBrowserRoutes] : [])
    ]
  })
}

export function getOrcadUpdateTransportRepair(userDataPath: string, environmentId: string) {
  return repairs.get(key(userDataPath, environmentId))
}

export function hasCurrentOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string
): boolean {
  return (
    getOrcadUpdateTransportRepair(userDataPath, environmentId)?.generation ===
    getRuntimeEnvironmentTransportGeneration(environmentId)
  )
}

export function shouldOfferOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string
): boolean {
  const repair = getOrcadUpdateTransportRepair(userDataPath, environmentId)
  return Boolean(
    repair &&
    (repair.browserRetirements.length > 0 ||
      repair.generation === getRuntimeEnvironmentTransportGeneration(environmentId))
  )
}

export function finishOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string,
  repair: TransportRepair
): void {
  const id = key(userDataPath, environmentId)
  if (repairs.get(id) === repair) {
    repairs.delete(id)
  }
}
