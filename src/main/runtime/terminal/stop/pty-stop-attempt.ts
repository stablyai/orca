type StopOwner = {
  markPtyStopRequested(id: string): void
  clearPtyStopRequest(id: string): void
}

const attempts = new WeakMap<StopOwner, Map<string, symbol>>()

export function supersedePtyStop(owner: StopOwner, id: string): void {
  attempts.get(owner)?.delete(id)
}

export function beginPtyStop(owner: StopOwner | undefined, id: string) {
  owner?.markPtyStopRequested?.(id)
  const active = (owner && attempts.get(owner)) ?? new Map<string, symbol>()
  const token = Symbol()
  if (owner) {
    attempts.set(owner, active)
    active.set(id, token)
  }
  return (stopped: boolean) => {
    if (active.get(id) === token) {
      active.delete(id)
      if (!stopped) {
        owner?.clearPtyStopRequest?.(id)
      }
    }
  }
}
