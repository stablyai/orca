// Keep retry evidence across readiness and pairing failures in the desktop that owns the transport.
type TransportRepair = { generation: number }
const repairs = new Map<string, TransportRepair>()
const key = (userDataPath: string, environmentId: string) =>
  JSON.stringify([userDataPath, environmentId])

export function noteOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string,
  generation: number
): void {
  repairs.set(key(userDataPath, environmentId), { generation })
}

export function getOrcadUpdateTransportRepair(userDataPath: string, environmentId: string) {
  return repairs.get(key(userDataPath, environmentId))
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
