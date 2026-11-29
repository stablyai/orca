import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'
import { addListenerToMap } from '../layout/terminal-listener-map'

/** Tells a screen's readers that a restore changed its headless model, which no output announces;
 *  a reader catches up on the model itself before reading it. */
export class HeadlessScreenSeedSignals {
  private readonly listeners = new Map<string, Set<() => void>>()

  subscribe(ptyId: string, listener: () => void): () => void {
    return addListenerToMap(this.listeners, ptyId, listener)
  }

  notify(ptyId: string): void {
    const listeners = this.listeners.get(ptyId)
    if (listeners) {
      notifyRuntimeListeners(listeners, (listener) => listener(), 'screen-seeded')
    }
  }
}
