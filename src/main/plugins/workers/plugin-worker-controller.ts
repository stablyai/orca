import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { resolveContainedPluginArtifact } from '../artifacts/plugin-contained-artifact'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import { PluginWorkerManager } from './plugin-worker-manager'
import type { PluginWorkerManagerOptions } from './worker-supervision/plugin-worker-manager-options'
import type {
  PluginWorkerFactory,
  PluginWorkerSpawnSpec
} from './worker-supervision/plugin-worker-startup'
import {
  buildPluginWorkerSpawnSpec,
  pluginWorkerSpawnSpecsEqual
} from './worker-admission/plugin-worker-spawn-spec'
import type { PluginWorkerHandle } from './parent-process/plugin-host-process-types'
import type { PluginRunState } from './worker-supervision/plugin-supervisor'
import type { PluginWorkerPanelPost } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'

export type PluginWorkerControllerOptions = {
  entryPath: string
  maxActive?: number
  idleReapMs?: number
  workerFactory?: PluginWorkerFactory
  contentVerifier: PluginContentVerifier
  capabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  isCurrentApproved: (spec: PluginWorkerSpawnSpec) => boolean
  /** Gates crash restarts: a refresh's temporary pause is not revocation. */
  isApprovalKept?: (spec: PluginWorkerSpawnSpec) => boolean
  executeHostCall: PluginWorkerManagerOptions['executeHostCall']
  onPanelPost?: (pluginKey: string, post: PluginWorkerPanelPost) => void
  log: (pluginKey: string) => (level: 'info' | 'warn' | 'error', line: string) => void
  onStateChanged: (pluginKey: string) => void
}

export class PluginWorkerController {
  private readonly manager: PluginWorkerManager
  private readonly activationErrors = new Map<string, string>()
  private readonly registeredSpecs = new Map<string, PluginWorkerSpawnSpec>()
  private readonly stopTokens = new Map<string, number>()
  private reconcileGeneration = 0

  constructor(private readonly options: PluginWorkerControllerOptions) {
    this.manager = new PluginWorkerManager({
      entryPath: options.entryPath,
      maxActive: options.maxActive,
      idleReapMs: options.idleReapMs,
      workerFactory: options.workerFactory,
      executeHostCall: options.executeHostCall,
      onPanelPost: options.onPanelPost,
      log: options.log,
      onWorkerStateChange: options.onStateChanged
    })
  }

  runningHandle(pluginKey: string): PluginWorkerHandle | null {
    return this.manager.runningHandle(pluginKey)
  }

  state(pluginKey: string): { state: PluginRunState; restarts: number } {
    return {
      state: this.manager.runState(pluginKey),
      restarts: this.manager.restartCount(pluginKey)
    }
  }

  activationError(pluginKey: string): string | null {
    return this.activationErrors.get(pluginKey) ?? null
  }

  async ensure(
    plugin: ValidDiscoveredPlugin,
    onActivating?: () => void
  ): Promise<PluginWorkerHandle> {
    if (!plugin.manifest.main) {
      throw new Error(`plugin ${plugin.pluginKey} has no worker entry`)
    }
    const stopToken = this.stopTokens.get(plugin.pluginKey)
    try {
      const capabilities = this.options.capabilities(plugin.pluginKey)
      if (!capabilities) {
        throw new Error(`plugin ${plugin.pluginKey} is no longer approved`)
      }
      const spec = buildPluginWorkerSpawnSpec(plugin, capabilities)
      this.assertCurrentApproved(spec)
      // Why before file I/O: a reconcile during resolution must see this spec and bump its stop token.
      this.registeredSpecs.set(plugin.pluginKey, spec)
      await resolveContainedPluginArtifact(plugin.rootDir, plugin.manifest.main)
      this.assertCurrentApproved(spec)
      // Why per spawn and uncached: an integrity check (not a sandbox) that bytes didn't change
      // between a crash and its restart; an already running worker is reused without hashing.
      const activation = this.manager.ensureActive(spec, {
        assertApproved: () => {
          if (!(this.options.isApprovalKept ?? this.options.isCurrentApproved)(spec)) {
            throw new Error(`plugin ${spec.pluginKey} changed or is no longer approved`)
          }
        },
        verifyBeforeSpawn: () =>
          this.options.contentVerifier.verifyNow({
            pluginKey: plugin.pluginKey,
            rootDir: plugin.rootDir,
            contentHash: spec.reviewedContentHash ?? null,
            devFolder: plugin.isDev
          })
      })
      onActivating?.()
      const handle = await activation
      if (!this.options.isCurrentApproved(spec)) {
        await this.manager.stopCurrent(plugin.pluginKey)
        throw new Error(`plugin ${plugin.pluginKey} changed or was disabled during activation`)
      }
      const declaredCommands = new Set(
        plugin.manifest.contributes.commands
          .filter((command) => command.action === undefined)
          .map((command) => command.id)
      )
      const undeclaredCommand = handle.commands.find((command) => !declaredCommands.has(command))
      if (undeclaredCommand) {
        await this.manager.stopCurrent(plugin.pluginKey)
        throw new Error(
          `plugin ${plugin.pluginKey} registered undeclared command ${undeclaredCommand}`
        )
      }
      this.activationErrors.delete(plugin.pluginKey)
      return handle
    } catch (error) {
      // Why: a deactivate or spec change cancelled this activation; its error must not outlive the clear.
      if (this.stopTokens.get(plugin.pluginKey) === stopToken) {
        this.activationErrors.set(
          plugin.pluginKey,
          error instanceof Error ? error.message : String(error)
        )
      }
      this.options.onStateChanged(plugin.pluginKey)
      throw error
    }
  }

  private assertCurrentApproved(spec: PluginWorkerSpawnSpec): void {
    if (!this.options.isCurrentApproved(spec)) {
      throw new Error(`plugin ${spec.pluginKey} changed or is no longer approved`)
    }
  }

  /** Stops workers whose spec changed. With `resolveUpdated`, a worker that was running
   *  restarts on its new spec so an update doesn't leave it stopped until the next trigger;
   *  the old worker finishes in the background what it already took. */
  async reconcile(
    nextSpecs: ReadonlyMap<string, PluginWorkerSpawnSpec>,
    resolveUpdated?: (pluginKey: string) => ValidDiscoveredPlugin | null
  ): Promise<void> {
    const generation = ++this.reconcileGeneration
    const running = this.manager.trackedSpecs()
    const current = new Map([...this.registeredSpecs, ...running])
    const restarts: ValidDiscoveredPlugin[] = []
    // Started together: no stop waits for another plugin's worker.
    const stops = [this.manager.replaced.stop((pluginKey) => !nextSpecs.has(pluginKey))]
    for (const [pluginKey, spec] of current) {
      const next = nextSpecs.get(pluginKey)
      if (next && pluginWorkerSpawnSpecsEqual(spec, next)) {
        continue
      }
      this.registeredSpecs.delete(pluginKey)
      this.activationErrors.delete(pluginKey)
      this.bumpStopToken(pluginKey)
      const updated = next && running.has(pluginKey) ? resolveUpdated?.(pluginKey) : null
      if (updated) {
        stops.push(this.manager.replace(pluginKey))
        restarts.push(updated)
      } else {
        stops.push(this.manager.deactivate(pluginKey))
      }
    }
    await Promise.all(stops)
    // Why after every stop and generation-checked: a newer reconcile or dispose owns the workers.
    if (generation !== this.reconcileGeneration) {
      return
    }
    await Promise.all(restarts.map((plugin) => this.beginRestart(plugin)))
  }

  /** Resolves once a later stop or update can cancel the start, not once the worker is ready: a
   *  disable or revocation queued behind a refresh must not wait for a slow one. */
  private beginRestart(plugin: ValidDiscoveredPlugin): Promise<void> {
    return new Promise((resolve) => {
      this.ensure(plugin, resolve).then(
        () => resolve(),
        () => resolve()
      )
    })
  }

  async deactivate(pluginKey: string): Promise<void> {
    this.registeredSpecs.delete(pluginKey)
    this.activationErrors.delete(pluginKey)
    this.bumpStopToken(pluginKey)
    await this.manager.deactivate(pluginKey)
  }

  private bumpStopToken(pluginKey: string): void {
    this.stopTokens.set(pluginKey, (this.stopTokens.get(pluginKey) ?? 0) + 1)
  }

  reapIdle(): void {
    this.manager.reapIdle()
  }

  dispose(): Promise<void> {
    this.reconcileGeneration += 1
    return this.manager.disposeAll()
  }
}
