import type { EventEmitter } from 'node:events'

/** As in Electron: once closed, only isDestroyed and the listener methods still answer. */
export function throwLikeDestroyed(target: EventEmitter): void {
  const get = (): never => {
    throw new TypeError('Object has been destroyed')
  }
  for (const key of Object.keys(target)) {
    if (key !== 'isDestroyed' && !key.startsWith('_')) {
      Object.defineProperty(target, key, { get })
    }
  }
}
