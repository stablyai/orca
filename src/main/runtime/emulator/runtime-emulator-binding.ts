import type { EmulatorBridge } from '../../emulator/emulator-bridge'

/** The host's emulator bridge: installed directly, or loaded on first use. */
export class RuntimeEmulatorBinding {
  private bridge: EmulatorBridge | null = null
  private loader: (() => Promise<EmulatorBridge>) | null = null
  private loading: Promise<EmulatorBridge> | null = null

  get(): EmulatorBridge | null {
    return this.bridge
  }

  set(bridge: EmulatorBridge | null): void {
    this.bridge = bridge
    this.loader = null
    this.loading = null
  }

  setLoader(loader: () => Promise<EmulatorBridge>): void {
    this.loader = loader
    this.loading = null
  }

  ensure(): Promise<EmulatorBridge | null> {
    if (this.bridge) {
      return Promise.resolve(this.bridge)
    }
    const loader = this.loader
    if (!loader) {
      return Promise.resolve(null)
    }
    if (!this.loading) {
      this.loading = loader()
        .then((bridge) => {
          this.bridge = bridge
          return bridge
        })
        .catch((error: unknown) => {
          this.loading = null
          throw error
        })
    }
    return this.loading
  }
}
