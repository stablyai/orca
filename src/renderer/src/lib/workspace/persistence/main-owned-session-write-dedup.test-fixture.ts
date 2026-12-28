import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'

type WindowIdentity = { windowKey: string; windowKind: PreloadWindowKind }

export function setWindowOwnership(identity: WindowIdentity | null): void {
  if (!identity) {
    Reflect.deleteProperty(globalThis, 'window')
    return
  }
  Reflect.set(globalThis, 'window', { api: { ownership: identity } })
}
