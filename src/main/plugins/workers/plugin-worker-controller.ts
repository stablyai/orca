import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginHostCallOutcome } from '../../../shared/plugins/frames/plugin-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { resolveContainedPluginArtifact } from '../artifacts/plugin-contained-artifact'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import { PluginWorkerManager } from './plugin-worker-manager'
import type {
  PluginWorkerFactory,
  PluginWorkerSpawnSpec
} from './worker-supervision/plugin-worker-startup'
import { PluginWorkerRefusedError } from './worker-supervision/plugin-worker-refused-error'
import { PluginWorkerRestartingError } from './worker-supervision/plugin-worker-restarting-error'
import {
  buildPluginWorkerSpawnSpec,
  pluginWorkerSpawnSpecsEqual
} from './worker-admission/plugin-worker-spawn-spec'
import type { PluginWorkerHandle } from './parent-process/plugin-host-process-types'
import type { PluginRunState } from './worker-supervision/plugin-supervisor'
import type { PluginWorkerPanelPost } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { errorMessage } from '../../../shared/errors/error-message'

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
  executeHostCall: (
    pluginKey: string,
    method: string,
    params: unknown,
    signal?: AbortSignal
  ) => Promise<PluginHostCallOutcome>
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
    return this.activationErrors.get(pluginKey) ?? this.manager.refusal(pluginKey)
  }

  async ensure(plugin: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> {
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
      const handle = await this.manager.ensureActive(spec, {
        assertApproved: () => {
          if (!(this.options.isApprovalKept ?? this.options.isCurrentApproved)(spec)) {
            throw new Error(`plugin ${spec.pluginKey} changed or is no longer approved`)
          }
        },
        verifyBeforeSpawn: () =>
          this.options.contentVerifier
            .verifyNow({
              pluginKey: plugin.pluginKey,
              rootDir: plugin.rootDir,
              contentHash: spec.reviewedContentHash ?? null
            })
            .catch((error: unknown) => {
              throw new PluginWorkerRefusedError(errorMessage(error))
            }),
        checkReady: (ready) => assertRegisteredAsDeclared(plugin, ready)
      })
      if (!this.options.isCurrentApproved(spec)) {
        await this.manager.deactivate(plugin.pluginKey)
        throw new Error(`plugin ${plugin.pluginKey} changed or was disabled during activation`)
      }
      try {
        assertRegisteredAsDeclared(plugin, handle)
      } catch (error) {
        await this.manager.deactivate(plugin.pluginKey)
        throw error
      }
      const declaredTaskSources = new Set(
        plugin.manifest.contributes.taskSources.map((source) => source.id)
      )
      const undeclaredTaskSource = handle.taskSources?.find(
        (sourceId) => !declaredTaskSources.has(sourceId)
      )
      if (undeclaredTaskSource) {
        await this.manager.deactivate(plugin.pluginKey)
        throw new Error(
          `plugin ${plugin.pluginKey} registered undeclared task source ${undeclaredTaskSource}`
        )
      }
      this.activationErrors.delete(plugin.pluginKey)
      return handle
    } catch (error) {
      if (error instanceof PluginWorkerRestartingError) {
        this.activationErrors.delete(plugin.pluginKey)
        throw error
      }
      // Why: a deactivate or spec change cancelled this activation; its error must not outlive the clear.
      if (this.stopTokens.get(plugin.pluginKey) === stopToken) {
        this.activationErrors.set(plugin.pluginKey, errorMessage(error))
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
   *  restarts on its new spec so an update doesn't leave it stopped until the next trigger. */
  async reconcile(
    nextSpecs: ReadonlyMap<string, PluginWorkerSpawnSpec>,
    resolveUpdated?: (pluginKey: string) => ValidDiscoveredPlugin | null
  ): Promise<void> {
    const generation = ++this.reconcileGeneration
    const running = this.manager.trackedSpecs()
    const current = new Map([...this.registeredSpecs, ...running])
    const restarts: ValidDiscoveredPlugin[] = []
    for (const [pluginKey, spec] of current) {
      const next = nextSpecs.get(pluginKey)
      if (next && pluginWorkerSpawnSpecsEqual(spec, next)) {
        continue
      }
      this.registeredSpecs.delete(pluginKey)
      this.activationErrors.delete(pluginKey)
      this.bumpStopToken(pluginKey)
      await this.manager.deactivate(pluginKey)
      const updated = next && running.has(pluginKey) ? resolveUpdated?.(pluginKey) : null
      if (updated) {
        restarts.push(updated)
      }
    }
    // Why after every stop and generation-checked: a newer reconcile or dispose owns the workers.
    if (generation !== this.reconcileGeneration) {
      return
    }
    await Promise.all(restarts.map((plugin) => this.ensure(plugin).catch(() => undefined)))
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

  dispose(closeWithinMs?: number): Promise<void> {
    this.reconcileGeneration += 1
    return this.manager.disposeAll(closeWithinMs)
  }
}

function assertRegisteredAsDeclared(
  plugin: ValidDiscoveredPlugin,
  handle: PluginWorkerHandle
): void {
  const declaredCommands = new Set(
    plugin.manifest.contributes.commands
      .filter((command) => command.action === undefined)
      .map((command) => command.id)
  )
  const undeclaredCommand = handle.commands.find((command) => !declaredCommands.has(command))
  if (undeclaredCommand) {
    throw new PluginWorkerRefusedError(
      `plugin ${plugin.pluginKey} registered undeclared command ${undeclaredCommand}`
    )
  }
  if (handle.chat) {
    const registered = new Set(handle.chat.apps)
    const declared = new Set(plugin.manifest.contributes.chatApps?.map((app) => app.id))
    const wrong = [...registered.symmetricDifference(declared)][0]
    if (wrong !== undefined) {
      throw new PluginWorkerRefusedError(
        declared.has(wrong)
          ? `plugin ${plugin.pluginKey} did not register its chat app ${wrong} in activate`
          : `plugin ${plugin.pluginKey} registered undeclared chat app ${wrong}`
      )
    }
  }
}
