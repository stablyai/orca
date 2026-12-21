import type { OrcaRuntimeService } from '../orca-runtime'
import {
  readMobilePushDeliveryModeOverride,
  resolveMobilePushDeliveryMode,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'

type RuntimeStore = ReturnType<OrcaRuntimeService['requireStore']>

type GatedTarget = {
  start(): void
  /** Turning Off may clean up what the target left on the gateway; quitting uses its plain stop. */
  stopForModeOff(): void
}

/** This host's push mode: the environment wins over Settings, read on each use so a change applies to the next push. */
export class MobilePushModeSource {
  private readonly override: MobilePushDeliveryMode | null
  private readonly gates = new Set<() => void>()
  private storeSubscription: { store: RuntimeStore; unsubscribe: (() => void) | undefined } | null =
    null

  constructor(
    private readonly runtime: Pick<OrcaRuntimeService, 'requireStore'>,
    env: NodeJS.ProcessEnv = process.env
  ) {
    this.override = readMobilePushDeliveryModeOverride(env)
  }

  current(): MobilePushDeliveryMode {
    if (this.override) {
      return this.override
    }
    const store = this.readStore()
    // Without settings the user's choice is unknown, so send nothing rather than full content.
    return store
      ? resolveMobilePushDeliveryMode(null, store.getSettings().notifications?.mobilePushMode)
      : 'disabled'
  }

  /** Runs `target` only while push is not Off, following Settings changes; returns an unsubscribe. */
  gate(target: GatedTarget): () => void {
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
        target.stopForModeOff()
      }
    }
    this.gates.add(sync)
    sync()
    return () => {
      this.gates.delete(sync)
      if (this.gates.size === 0) {
        this.storeSubscription?.unsubscribe?.()
        this.storeSubscription = null
      }
    }
  }

  private readStore(): RuntimeStore | null {
    let store: RuntimeStore
    try {
      store = this.runtime.requireStore()
    } catch {
      return null
    }
    this.subscribeTo(store)
    return store
  }

  /** The store may come up after the push service, or be replaced; gates follow the current one. */
  private subscribeTo(store: RuntimeStore): void {
    if (this.gates.size === 0 || this.storeSubscription?.store === store) {
      return
    }
    this.storeSubscription?.unsubscribe?.()
    this.storeSubscription = {
      store,
      unsubscribe: store.onSettingsChanged?.(() => {
        for (const sync of this.gates) {
          sync()
        }
      })
    }
    // Settings may have changed while no store was readable; re-entry returns early on the same store.
    for (const sync of this.gates) {
      sync()
    }
  }
}
