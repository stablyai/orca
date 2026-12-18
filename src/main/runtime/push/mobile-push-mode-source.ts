import type { OrcaRuntimeService } from '../orca-runtime'
import {
  readMobilePushDeliveryModeOverride,
  resolveMobilePushDeliveryMode,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'

type RuntimeStore = ReturnType<OrcaRuntimeService['requireStore']>

/** This host's push mode: the environment wins over Settings, read on each use so a change applies to the next push. */
export class MobilePushModeSource {
  private readonly override = readMobilePushDeliveryModeOverride()

  constructor(private readonly runtime: Pick<OrcaRuntimeService, 'requireStore'>) {}

  current(): MobilePushDeliveryMode {
    return resolveMobilePushDeliveryMode(
      this.override,
      this.readStore()?.getSettings().notifications?.mobilePushMode
    )
  }

  /** Runs `target` only while push is not Off, following Settings changes; returns an unsubscribe. */
  gate(target: { start(): void; stop(): void }): () => void {
    let running = false
    const sync = (): void => {
      const shouldRun = this.current() !== 'disabled'
      if (shouldRun === running) {
        return
      }
      running = shouldRun
      if (shouldRun) {
        target.start()
      } else {
        target.stop()
      }
    }
    sync()
    const unsubscribe = this.readStore()?.onSettingsChanged?.(sync)
    return () => unsubscribe?.()
  }

  private readStore(): RuntimeStore | null {
    try {
      return this.runtime.requireStore()
    } catch {
      return null
    }
  }
}
