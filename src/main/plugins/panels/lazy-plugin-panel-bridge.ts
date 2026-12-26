import type { PluginEventName } from '../../../shared/plugins/manifest/plugin-manifest'
import type {
  PluginDataArea,
  PluginWorkerPanelPost
} from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type {
  PluginPanelBridge,
  PluginPanelBridgeDependencies,
  PluginPanelRequest
} from './plugin-panel-bridge'

export class LazyPluginPanelBridge {
  private bridge: PluginPanelBridge | null = null
  private pending: Promise<PluginPanelBridge> | null = null
  private disposed = false
  private readonly pendingPanelCalls = new Set<{ panelId: string }>()
  get isDisposed(): boolean {
    return this.disposed
  }
  private readonly interest = new Set<() => void>()
  onInterestChanged(listener: () => void): () => void {
    this.interest.add(listener)
    return () => {
      this.interest.delete(listener)
    }
  }
  private emitInterest(): void {
    for (const listener of this.interest) {
      listener()
    }
  }

  constructor(private readonly deps: PluginPanelBridgeDependencies) {}

  private load(): Promise<PluginPanelBridge> {
    if (this.bridge) {
      return Promise.resolve(this.bridge)
    }
    if (!this.pending) {
      const pending = import('./plugin-panel-bridge')
        .then(({ PluginPanelBridge }) => {
          const bridge = new PluginPanelBridge({
            ...this.deps,
            interestChanged: () => this.emitInterest()
          })
          if (this.disposed) {
            bridge.dispose()
          }
          this.bridge = bridge
          return bridge
        })
        .catch((error: unknown) => {
          if (this.pending === pending) {
            this.pending = null
          }
          throw error
        })
      this.pending = pending
    }
    return this.pending
  }

  async open(
    ...args: Parameters<PluginPanelBridge['open']>
  ): Promise<ReturnType<PluginPanelBridge['open']>> {
    const call = { panelId: args[0].id }
    this.pendingPanelCalls.add(call)
    try {
      const bridge = await this.load()
      if (this.disposed || !this.pendingPanelCalls.has(call)) {
        return () => {}
      }
      return bridge.open(...args)
    } finally {
      this.pendingPanelCalls.delete(call)
    }
  }

  close(panelId: string): void {
    for (const call of this.pendingPanelCalls) {
      if (call.panelId === panelId) {
        this.pendingPanelCalls.delete(call)
      }
    }
    this.bridge?.close(panelId)
  }

  async subscribe(...args: Parameters<PluginPanelBridge['subscribe']>): Promise<void> {
    const call = { panelId: args[1] }
    this.pendingPanelCalls.add(call)
    try {
      const bridge = await this.load()
      if (!this.disposed && this.pendingPanelCalls.has(call)) {
        bridge.subscribe(...args)
      }
    } finally {
      this.pendingPanelCalls.delete(call)
    }
  }

  hasSubscribers(event: PluginEventName): boolean {
    return this.bridge?.hasSubscribers(event) ?? false
  }

  async request(request: PluginPanelRequest): ReturnType<PluginPanelBridge['request']> {
    return (await this.load()).request(request)
  }

  onWorkerPost(pluginKey: string, post: PluginWorkerPanelPost): void {
    this.bridge?.onWorkerPost(pluginKey, post)
  }

  publishEvent(event: PluginEventName, raw: unknown, only?: { pluginKey: string }): number {
    return this.bridge?.publishEvent(event, raw, only) ?? 0
  }

  dataChanged(pluginKey: string, area: PluginDataArea, key: string): void {
    if (this.bridge) {
      this.bridge.dataChanged(pluginKey, area, key)
      return
    }
    this.deps.runningWorker(pluginKey)?.notifyDataChanged({ area, key })
  }

  dispose(): void {
    this.disposed = true
    this.pendingPanelCalls.clear()
    this.emitInterest()
    this.interest.clear()
    this.bridge?.dispose()
  }
}
