import { AsyncLocalStorage } from 'node:async_hooks'

const guards = new AsyncLocalStorage<() => boolean>()
export class LarkOwnerRouteRevoked extends Error {
  constructor() {
    super('owner_dm_pairing_required')
  }
}
export function captureLarkOutboundCheck(): () => void {
  const allowed = guards.getStore()
  return () => {
    if (allowed?.() === false) {
      throw new LarkOwnerRouteRevoked()
    }
  }
}
export function withLarkOutboundGuard<T>(allowed: () => boolean, run: () => T): T {
  return guards.run(allowed, run)
}
