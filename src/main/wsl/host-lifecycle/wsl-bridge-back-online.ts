import { createListenerSet } from '#shared/collections/listener-set'
import { outsideWslUserAct } from '../discovery/wsl-user-act-scope'
import { setWslBridgeBackOnlineSignal } from './wsl-bridge-offline'

const backOnline = createListenerSet()

// Later, as a read deep inside other work can be what ends it; and never with that work's user act,
// which would let a retry start the distro.
setWslBridgeBackOnlineSignal(() => {
  void Promise.resolve().then(() => outsideWslUserAct(backOnline.notify))
})

/** Offline ended mid-run: what it refused is asked for again, never starting a distro. */
export function onWslBridgeBackOnline(listener: () => void): () => void {
  return backOnline.subscribe(() => {
    try {
      listener()
    } catch (error) {
      console.warn('[wsl] bridge back online:', error)
    }
  })
}
