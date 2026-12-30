import type { PluginEventName } from '#shared/plugins/contributions/plugin-event-contribution'
import {
  capabilityKinds,
  type PluginCapabilityKind
} from '#shared/plugins/capabilities/plugin-capabilities'
import type {
  PluginActivationState,
  PluginConsentLists
} from '#shared/plugins/approval/plugin-consent-state'
import {
  discoverPlugins,
  getPluginsDataDir,
  getUserPluginsDir,
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './discovery/plugin-discovery'
import { PluginAuditLog, type PluginAuditEntry } from './logging/plugin-audit-log'
import { PluginContentVerifier } from './artifacts/plugin-content-integrity'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'
import {
  createPluginServiceHostCall,
  pluginPanelBridgeServices,
  resolvePluginServiceHostCallPolicy,
  type PluginServiceHostCall
} from './runtime/plugin-service-host-call'
import { LazyPluginPanelBridge } from './panels/lazy-plugin-panel-bridge'
import { LazyPluginPanelController } from './panels/lazy-plugin-panel-controller'
import { pluginNeedsResidentWorker } from './workers/worker-admission/plugin-resident-worker'
import { LazyPluginWorkerController } from './workers/lazy-plugin-worker-controller'
import { PluginServiceHousekeeping } from './development/plugin-service-housekeeping'
import {
  collectApprovedWorkerSpecs,
  isApprovedWorkerSpec
} from './workers/worker-admission/plugin-worker-reconciliation'
import { pluginHoldsConnection } from './workers/worker-admission/plugin-chat-app-connection'
import type { PluginWorkerHandle } from './workers/parent-process/plugin-host-process-types'
import type { PluginRunState } from './workers/worker-supervision/plugin-supervisor'
import {
  isPluginApproved,
  livePluginActivationState,
  pluginPolicyBlockError,
  snapshotPluginConsentLists
} from './activation/plugin-activation-policy'
import { createPluginContentPacks } from './contributions/plugin-content-pack-registry'
import type { PluginServiceOptions } from './plugin-service-options'
import type { PluginChangeEvent } from '#shared/plugins/events/plugin-change-event'
import {
  PluginDiscoveryTracker,
  waitForPluginRefreshSettlement
} from './activation/plugin-refresh-settlement'
import { PluginReconciledRevisions } from './activation/plugin-reconciled-revisions'
import { invokePluginWorkerCommand } from './commands/plugin-command-invocation'
import { deliverPluginEvent, pluginWorkersWantEvent } from './events/plugin-event-delivery'
import type { PluginEventDeliveryContext } from './events/plugin-event-delivery'
import {
  noteWorkspaceContextReads,
  PluginWorkspaceChangeFilter
} from './events/plugin-workspace-change-filter'
import { PluginInstallationState } from './installation/plugin-installation-state'

export class PluginService {
  readonly options: PluginServiceOptions
  private readonly audit: PluginAuditLog
  private readonly workerController: LazyPluginWorkerController
  private readonly contentVerifier = new PluginContentVerifier()
  readonly contentPacks: ReturnType<typeof createPluginContentPacks>
  readonly panels: LazyPluginPanelController
  readonly panelBridge: LazyPluginPanelBridge
  private readonly hostCall: PluginServiceHostCall
  // Which workspace context each plugin's worker may hold, so it hears only real changes.
  private readonly workerWorkspaceChanges = new PluginWorkspaceChangeFilter()
  private readonly changeListeners = new Set<(event: PluginChangeEvent) => void>()
  private readonly discovery = new PluginDiscoveryTracker()
  private readonly housekeeping = new PluginServiceHousekeeping()
  private runtimeDelegate: PluginRuntimeDelegate | null = null
  private initPromise: Promise<void> | null = null
  private refreshChain: Promise<void> = Promise.resolve()
  private latestRefresh: Promise<void> | null = null
  private disposed = false
  private readonly reconciled: PluginReconciledRevisions
  private readonly installed = new PluginInstallationState({
    pluginsDir: () => getUserPluginsDir(this.options.userDataPath),
    deactivate: (pluginKey) => this.workerController.deactivate(pluginKey),
    notifyChanged: () => this.notifyChanged(false)
  })

  constructor(options: PluginServiceOptions) {
    this.options = options
    this.contentPacks = createPluginContentPacks(this.contentVerifier, options)
    this.reconciled = new PluginReconciledRevisions(this.contentPacks, options)
    this.audit = new PluginAuditLog(getPluginsDataDir(options.userDataPath))
    const resolveApproved = (pluginKey: string, allowRefreshPause = false) =>
      this.findApprovedPlugin(pluginKey, allowRefreshPause)
    this.panelBridge = new LazyPluginPanelBridge({
      findApprovedPlugin: (pluginKey) => resolveApproved(pluginKey),
      grantedCapabilities: (pluginKey) => this.getGrantedCapabilities(pluginKey),
      ensureWorker: (plugin) => this.workerController.ensure(plugin),
      runningWorker: (pluginKey) => this.workerController.runningHandle(pluginKey),
      log: (pluginKey) => this.installed.captureLog(pluginKey, 'warn'),
      runtimeDelegate: () => this.runtimeDelegate
    })
    this.hostCall = createPluginServiceHostCall((pluginKey, caller) =>
      resolvePluginServiceHostCallPolicy({
        pluginKey,
        caller,
        findApprovedPlugin: resolveApproved,
        runtimeDelegate: this.runtimeDelegate,
        pluginsDataDir: getPluginsDataDir(this.options.userDataPath),
        desktop: this.options.getDesktopFrameServices?.(),
        panels: pluginPanelBridgeServices(this.panelBridge),
        sinks: this.options,
        audit: this.audit,
        log: (pluginKey) => this.installed.captureLog(pluginKey, 'info')
      })
    )
    this.panels = new LazyPluginPanelController({
      resolveApprovedPlugin: resolveApproved,
      contentVerifier: this.contentVerifier,
      executeHostCall: (pluginKey, method, params, surface, caller) =>
        this.executeHostCall(pluginKey, method, params, surface, caller),
      log: (pluginKey) => this.installed.captureLog(pluginKey, 'error'),
      onSessionClosed: (panelId) => this.panelBridge.close(panelId)
    })
    this.workerController = new LazyPluginWorkerController({
      entryPath: options.hostEntryPath ?? '',
      maxActive: options.maxActiveWorkers,
      idleReapMs: options.idleReapMs,
      workerFactory: options.workerFactory,
      contentVerifier: this.contentVerifier,
      capabilities: (pluginKey) => this.getGrantedCapabilities(pluginKey),
      isCurrentApproved: (spec) => isApprovedWorkerSpec(spec, resolveApproved(spec.pluginKey)),
      isApprovalKept: (spec) => isApprovedWorkerSpec(spec, resolveApproved(spec.pluginKey, true)),
      executeHostCall: noteWorkspaceContextReads(
        (pluginKey, method, params: unknown, signal?: AbortSignal) =>
          this.executeHostCall(
            pluginKey,
            method,
            params,
            'worker',
            signal ? { signal } : undefined
          ),
        this.workerWorkspaceChanges
      ),
      onPanelPost: (pluginKey, post) => this.panelBridge.onWorkerPost(pluginKey, post),
      log: (pluginKey) => this.installed.logs.capture(pluginKey),
      onStateChanged: () => this.notifyChanged(false),
      // Why: a stopped worker's next start holds no context, so a stale record must not hide a
      // later switch back to it.
      onWorkerStopped: (pluginKey) => this.workerWorkspaceChanges.forget(pluginKey)
    })
  }

  setRuntimeDelegate(delegate: PluginRuntimeDelegate | null): void {
    this.runtimeDelegate = delegate
  }

  readonly notifyAppearanceChanged = () => this.notifyChanged(true)

  readonly getLatestEnqueuedScanId = this.discovery.getLatestEnqueuedScanId

  readonly getCurrentDiscovery = this.discovery.getCurrentDiscovery

  readonly onDiscoveryCompleted = this.discovery.subscribe

  onChanged(listener: (event: PluginChangeEvent) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  private notifyChanged(contentPacksChanged: boolean): void {
    for (const listener of this.changeListeners) {
      listener({ contentPacksChanged })
    }
  }

  readonly initialize = (): Promise<void> => (this.initPromise ??= this.refresh())

  async whenReady(): Promise<void> {
    await (this.initPromise ?? Promise.resolve()).catch(() => undefined)
    // Client reads must wait for rollback-based content validation to settle.
    await waitForPluginRefreshSettlement(() => this.refreshChain)
  }

  readonly getLatestRefresh = (): Promise<void> | null => this.latestRefresh

  refresh(): Promise<void> {
    // Snapshot off→on transitions so reconciliation cannot miss worker/panel revocation.
    const enabled = this.options.isPluginSystemEnabled()
    const devPaths = this.options.getDevPluginPaths()
    const consentLists = snapshotPluginConsentLists(this.options)
    const scanId = this.discovery.allocateScanId(enabled)
    this.latestRefresh = this.enqueue(() =>
      this.performRefresh(enabled, devPaths, consentLists, scanId)
    )
    return this.latestRefresh
  }

  /** Serializes discovery, removal, and reconciliation so none sees another's partial state. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    const queued = this.refreshChain.then(work)
    this.refreshChain = queued.catch(() => undefined)
    return queued
  }

  private async performRefresh(
    enabled: boolean,
    devPaths: string[],
    consentLists: PluginConsentLists,
    scanId: number
  ): Promise<void> {
    if (this.disposed) {
      return
    }
    this.reconciled.beginRefresh()
    if (!enabled) {
      this.panels.revokeAll()
    }
    const next = enabled
      ? await discoverPlugins({
          pluginsDir: getUserPluginsDir(this.options.userDataPath),
          devPluginPaths: devPaths,
          hostVersion: this.options.hostVersion,
          requiredPluginKeys: consentLists.requiredPlugins
        })
      : []
    if (this.disposed) {
      return
    }
    // Publish identity before shutdown so triggers cannot restart old code.
    this.installed.discovered = next
    await this.reconciled.reconcile(next, (plugin) =>
      isPluginApproved(enabled, plugin, consentLists)
    )
    const nextSpecs = collectApprovedWorkerSpecs(next, (plugin) => this.isRuntimeApproved(plugin))
    // Notify before slow shutdown so feature-off unmounts panels immediately.
    this.notifyChanged(true)
    await this.workerController.reconcile(nextSpecs, (key) => this.findValidPlugin(key))
    if (this.disposed) {
      return
    }
    this.housekeeping.sync({
      enabled,
      devPaths,
      reapIdle: () => this.workerController.reapIdle(),
      refresh: () => void this.refresh()
    })
    this.notifyChanged(false)
    this.discovery.recordCompleted(scanId, enabled)
  }

  readonly getDiscovered = (): readonly DiscoveredPlugin[] => this.installed.discovered

  readonly recordApprovalAudit = (entry: PluginAuditEntry): Promise<void> =>
    this.audit.record(entry)

  readonly getLogs = (pluginKey: string) => this.installed.logs.get(pluginKey)

  readonly getLogsSince = (key: string, cursor?: string) => this.installed.logs.since(key, cursor)

  /** A log writer for one plugin that goes inert once the plugin is removed. */
  readonly captureLog = (pluginKey: string) => this.installed.logs.capture(pluginKey)

  readonly findValidPlugin = (pluginKey: string): ValidDiscoveredPlugin | null =>
    this.installed.findValid(pluginKey)

  /** Enabled, consented and not being removed: what may open frames or hand out its files. */
  findApprovedPlugin(pluginKey: string, allowRefreshPause = false): ValidDiscoveredPlugin | null {
    const plugin = this.findValidPlugin(pluginKey)
    return plugin && this.isApprovedPlugin(plugin, allowRefreshPause) ? plugin : null
  }

  readonly activationState = (plugin: ValidDiscoveredPlugin): PluginActivationState =>
    livePluginActivationState(this.options, plugin)

  /** findApprovedPlugin for a plugin already in hand from getDiscovered, without the key lookup. */
  readonly isApprovedPlugin = (plugin: ValidDiscoveredPlugin, allowRefreshPause = false): boolean =>
    !this.installed.isRemoving(plugin) && this.isRuntimeApproved(plugin, allowRefreshPause)

  private isRuntimeApproved(plugin: ValidDiscoveredPlugin, allowRefreshPause = false): boolean {
    return (
      (!plugin.isDev || this.options.getDevPluginPaths().includes(plugin.rootDir)) &&
      this.activationState(plugin) === 'approved' &&
      !this.contentPacks.error(plugin.pluginKey) &&
      !pluginPolicyBlockError(this.options, plugin.pluginKey) &&
      (allowRefreshPause || this.reconciled.isReconciled(plugin))
    )
  }

  readonly workerState = (pluginKey: string): { state: PluginRunState; restarts: number } =>
    this.workerController.state(pluginKey)

  /** Its live process, without starting one. */
  runningWorker(pluginKey: string): PluginWorkerHandle | null {
    return this.workerController.runningHandle(pluginKey)
  }

  activationError(pluginKey: string): string | null {
    return (
      pluginPolicyBlockError(this.options, pluginKey) ??
      this.contentPacks.error(pluginKey) ??
      this.workerController.activationError(pluginKey)
    )
  }

  /** Null uniformly denies unapproved or departing plugins without exposing why. */
  getGrantedCapabilities(pluginKey: string): PluginCapabilityKind[] | null {
    const plugin = this.findApprovedPlugin(pluginKey)
    return plugin ? capabilityKinds(plugin.manifest.capabilities) : null
  }

  readonly executeHostCall = (
    ...args: Parameters<PluginServiceHostCall>
  ): ReturnType<PluginServiceHostCall> => this.hostCall(...args)

  invokeCommand(pluginKey: string, commandId: string, args?: unknown, startBy?: number) {
    const [plugin, workers] = [this.findApprovedPlugin(pluginKey), this.workerController]
    return invokePluginWorkerCommand(pluginKey, plugin, workers, commandId, args, startBy)
  }

  wantsEvent(event: PluginEventName): boolean {
    return (
      this.panelBridge.hasSubscribers(event) ||
      pluginWorkersWantEvent(event, this.installed.discovered, (p) => this.isApprovedPlugin(p))
    )
  }

  /** `previous`: for `workspace.changed`, the payload of the watcher's previous read. */
  emitEvent(event: PluginEventName, payload: unknown, previous?: unknown): void {
    if (this.options.isPluginSystemEnabled() && !this.disposed) {
      deliverPluginEvent({ event, payload, previous, ...this.eventDelivery })
      this.panelBridge.publishEvent(event, payload, undefined, previous)
    }
  }

  /** The real event path; `orca plugin dev emit` reuses it for one development plugin. */
  readonly eventDelivery: PluginEventDeliveryContext = {
    plugins: () => this.installed.discovered,
    ensureWorker: (plugin) => this.workerController.ensure(plugin),
    isRuntimeApproved: (plugin) => this.isApprovedPlugin(plugin),
    grantedCapabilities: (pluginKey) => this.getGrantedCapabilities(pluginKey),
    logWarning: (pluginKey) => this.installed.captureLog(pluginKey, 'warn'),
    workspaceChanges: this.workerWorkspaceChanges
  }

  /** Its files are still there, but it must not come back. */
  readonly isBeingRemoved = (pluginKey: string): boolean => {
    const plugin = this.findValidPlugin(pluginKey)
    return plugin !== null && this.installed.isRemoving(plugin)
  }

  setRemovalListener(listener: (() => void) | undefined): void {
    this.installed.onRemovalChanged = listener
  }

  readonly removePlugin = (pluginKey: string, remove: () => Promise<void>): Promise<void> =>
    this.enqueue(() => this.installed.remove(pluginKey, remove))

  /** Runs `replace`, which brings another version, while the plugin has no chat post under way: of one
   *  that is cut off nobody knows whether it arrived. */
  async replaceVersion<T>(pluginKey: string, replace: () => Promise<T>): Promise<T> {
    const chat = this.runningWorker(pluginKey)?.chat
    const resume = await chat?.holdPosts()
    try {
      if (chat && this.disposed) {
        // The end of its process ended the wait.
        throw new Error('Orca is quitting')
      }
      return await replace()
    } finally {
      resume?.()
    }
  }

  async deactivatePlugin(pluginKey: string): Promise<void> {
    await this.workerController.deactivate(pluginKey)
    this.notifyChanged(false)
  }

  async restartPlugin(pluginKey: string): Promise<void> {
    await this.deactivatePlugin(pluginKey)
    const plugin = this.findApprovedPlugin(pluginKey)
    if (plugin && pluginNeedsResidentWorker(plugin.manifest)) {
      // Why not awaited: a worker that never becomes ready would hold the restart; ensure records its error.
      void this.workerController.ensure(plugin).catch(() => undefined)
    }
  }

  /** Reconcile consent/enablement without rereading files or starting workers. */
  readonly reconcileActivationState = (): Promise<void> =>
    this.enqueue(() => this.performActivationStateReconciliation())

  private async performActivationStateReconciliation(): Promise<void> {
    await this.reconciled.reconcile(
      this.installed.discovered,
      (plugin) => this.activationState(plugin) === 'approved'
    )
    const nextSpecs = collectApprovedWorkerSpecs(this.installed.discovered, (plugin) =>
      this.isRuntimeApproved(plugin)
    )
    await this.workerController.reconcile(nextSpecs)
    this.notifyChanged(true)
  }

  /** For an exit that skips the quit teardown: a plugin's connection must not outlive this app. */
  async closeConnections(): Promise<void> {
    const holdsConnection = this.installed.discovered.some(
      (plugin) => !isInvalidDiscoveredPlugin(plugin) && pluginHoldsConnection(plugin.manifest)
    )
    if (holdsConnection) {
      await this.dispose()
    }
  }

  /** `closeWithinMs` shortens the time each worker gets to close. */
  async dispose(closeWithinMs?: number): Promise<void> {
    this.disposed = true
    this.housekeeping.dispose()
    this.panels.dispose()
    this.panelBridge.dispose()
    // Why stop workers first: a refresh may be waiting on a worker slot only shutdown releases.
    await Promise.all([
      this.workerController.dispose(closeWithinMs),
      this.refreshChain.catch(() => undefined)
    ])
    await this.audit.flush()
  }
}
