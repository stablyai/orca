// Keep retry evidence across readiness and pairing failures in the desktop that owns the transport.
const repairs = new Map<string, symbol>()
const key = (userDataPath: string, environmentId: string) =>
  JSON.stringify([userDataPath, environmentId])

export function noteOrcadUpdateTransportRepair(userDataPath: string, environmentId: string): void {
  repairs.set(key(userDataPath, environmentId), Symbol())
}

export function getOrcadUpdateTransportRepair(userDataPath: string, environmentId: string) {
  return repairs.get(key(userDataPath, environmentId))
}

export function finishOrcadUpdateTransportRepair(
  userDataPath: string,
  environmentId: string,
  repair: symbol
): void {
  const id = key(userDataPath, environmentId)
  if (repairs.get(id) === repair) {
    repairs.delete(id)
  }
}
