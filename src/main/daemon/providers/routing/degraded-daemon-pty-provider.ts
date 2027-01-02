import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { terminateResolvedDaemonSession } from '../../server/daemon-fenced-termination'
import type { PtyFencedTerminationRequest } from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { combineUnsubscribes } from './combine-unsubscribes'
import { DegradedDaemonListeners } from './degraded-daemon-listeners'
import { shutdownDegradedFallbackSessions } from './degraded-daemon-fallback-shutdown'
import { inspectPtyProviderProcess } from '../../../providers/pty/process-inspection'
import type { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtyBackgroundStreamEvent, PtyDataEvent } from '../../../providers/pty/events'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  adoptOwningProvider,
  attachDaemonOwnedSession,
  findDaemonAdapter,
  listProviderSessionIds
} from './degraded-daemon-session-routing'
import {
  DegradedDaemonFreshSpawnRouter,
  type DaemonSpawnProbeVerdict
} from './degraded-daemon-fresh-spawn-routing'
import { DegradedDaemonOwnerRecovery } from './degraded-daemon-owner-recovery'
import { RoutedPtyProvider } from './routed-pty-provider'

export class DegradedDaemonPtyProvider extends RoutedPtyProvider implements IPtyProvider {
  readonly isDegraded = true

  private current: DaemonPtyAdapter
  private legacy: DaemonPtyAdapter[]
  /** Runs terminals in this process, so they die with it. */
  readonly fallback: IPtyProvider
  readonly initiallyDaemonBacked: boolean
  private sessionProviders = new Map<string, IPtyProvider>()
  private freshSpawns: DegradedDaemonFreshSpawnRouter
  private ownerRecovery: DegradedDaemonOwnerRecovery
  private unsubscribers: (() => void)[] = []
  private mayUnavailableCurrentRun: (() => Promise<boolean>) | null = null
  private readonly listeners = new DegradedDaemonListeners()

  constructor(opts: {
    current: DaemonPtyAdapter
    legacy: DaemonPtyAdapter[]
    onLegacyRetainedForChats?: (adapter: DaemonPtyAdapter) => void
    fallback: IPtyProvider
    initiallyDaemonBacked?: boolean
    probeCurrentDaemonSpawn?: () => Promise<DaemonSpawnProbeVerdict>
    historyPath?: string
    /** Set when the current daemon failed to start; it owns nothing here until its spawn probe succeeds. */
    mayUnavailableCurrentRun?: () => Promise<boolean>
  }) {
    super()
    this.current = opts.current
    this.legacy = opts.legacy.slice()
    this.fallback = opts.fallback
    this.initiallyDaemonBacked = opts.initiallyDaemonBacked === true
    this.freshSpawns = new DegradedDaemonFreshSpawnRouter(opts, this.sessionProviders)
    this.ownerRecovery = new DegradedDaemonOwnerRecovery(
      this.allProviders(),
      this.allDaemonAdapters(),
      this.sessionProviders,
      (spawnOpts) => this.freshSpawns.spawn(spawnOpts)
    )

    this.unsubscribers.push(
      this.ownerRecovery.subscribe(
        this.allProviders(),
        this.legacy,
        opts.onLegacyRetainedForChats,
        (payload) => this.listeners.emitData(payload),
        (payload) => {
          this.freshSpawns.clearFallbackColdRestore(payload.id)
          this.ownerRecovery.forgetRoute(payload.id)
          this.listeners.emitExit(payload)
        }
      )
    )
    this.mayUnavailableCurrentRun = opts.mayUnavailableCurrentRun ?? null
    if (this.isCurrentUnavailable) {
      this.ownerRecovery.withhold(this.current)
    }
  }

  get isCurrentUnavailable(): boolean {
    return this.mayUnavailableCurrentRun !== null
  }

  followLocalSessions(local: LocalPtyProvider): void {
    this.unsubscribers.push(
      local.observeLocalSessions((id, incarnation) => {
        this.ownerRecovery.recordRoute(id, local, incarnation)
      })
    )
  }

  async discoverDaemonSessions(): Promise<void> {
    await this.ownerRecovery.discoverRoutes()
  }

  get routesFreshSpawnsToLocalProvider(): true | undefined {
    return this.freshSpawns.routesToFallback
  }

  recoverFreshSpawnRouting = async (): Promise<boolean> => {
    const recovered = await this.freshSpawns.recover()
    if (recovered) {
      this.admitCurrentDaemon()
    }
    return recovered
  }

  async reconnectCurrentDaemon(canSpawn: boolean): Promise<void> {
    this.admitCurrentDaemon()
    if (canSpawn) {
      this.freshSpawns.routeToCurrentDaemon()
    }
    await this.discoverDaemonSessions()
  }

  private admitCurrentDaemon(): void {
    if (this.isCurrentUnavailable) {
      this.mayUnavailableCurrentRun = null
      this.ownerRecovery.admit(this.current)
    }
  }

  supportsGitCredentialGuardHost = (id?: string): boolean =>
    this.freshSpawns.supportsGitGuardHost(id)

  canProvideAuthoritativeBufferSnapshot = (id: string): boolean =>
    this.freshSpawns.canProvideSnapshot(id)

  spawn = async (opts: PtySpawnOptions): Promise<PtySpawnResult> =>
    this.freshSpawns.decorateFallbackSpawn(opts, await this.ownerRecovery.spawn(opts))

  attach = (id: string): ReturnType<IPtyProvider['attach']> =>
    attachDaemonOwnedSession(this.providerFor(id), this.fallback, id)

  hasPty(id: string): boolean {
    const mapped = this.sessionProviders.get(id)
    return mapped ? (mapped.hasPty?.(id) ?? true) : this.findProviderForExistingSession(id) !== null
  }

  async probePtyLiveness(id: string): Promise<boolean | null> {
    const mapped = this.sessionProviders.get(id)
    if ((mapped && (mapped.hasPty?.(id) ?? true)) || this.fallback.hasPty?.(id)) {
      return true
    }
    const alive = await this.ownerRecovery.probe(id)
    return alive === false && (await this.mayUnavailableCurrentRun?.()) ? null : alive
  }

  // Unknown IDs cannot borrow listing authority from the fresh-spawn provider.
  providesAgentSessionOwnerListings = (ptyId: string): boolean =>
    this.ownerRecovery.getVerifiedRoute(ptyId)?.providesAgentSessionOwnerListings?.(ptyId) === true

  supportsFencedTermination = (id: string, requireIdle?: true): boolean =>
    this.ownerRecovery.getVerifiedRoute(id)?.supportsFencedTermination?.(id, requireIdle) === true

  killFenced = (request: PtyFencedTerminationRequest) =>
    terminateResolvedDaemonSession(request, () =>
      this.ownerRecovery.resolveFencedOwner(request.id, request.expectedIncarnationId)
    )

  shutdown = (id: string, opts: Parameters<IPtyProvider['shutdown']>[1]) =>
    this.freshSpawns.shutdown(id, opts, this.providerFor(id))

  setColorQueryReplyColors: IPtyProvider['setColorQueryReplyColors'] = (colors) =>
    this.allProviders().forEach((provider) => provider.setColorQueryReplyColors?.(colors))
  syncDeviceThemes = (deviceId?: string): void =>
    this.allProviders().forEach((provider) => provider.syncDeviceThemes?.(deviceId))

  // Foreground proof follows only an established route; other inspections keep their shipped unfenced shape.
  supportsForegroundObservation = (id: string) => this.ownerRecovery.observesForeground(id)
  inspectProcess(id: string, options?: Parameters<typeof inspectPtyProviderProcess>[2]) {
    const forwarded =
      options?.foregroundOnly === true ||
      options?.runningWorkSinceMs !== undefined ||
      options?.includeForegroundCommandLines === true
        ? options
        : undefined
    return this.hasPty(id) || options?.includeUnattached === true
      ? inspectPtyProviderProcess(this.providerFor(id), id, forwarded)
      : Promise.reject(new Error('terminal_gone'))
  }

  async serialize(ids: string[]): Promise<string> {
    return this.fallback.serialize(ids)
  }

  async revive(state: string): Promise<void> {
    await this.fallback.revive(state)
  }

  async listProcesses(
    opts?: Parameters<IPtyProvider['listProcesses']>[0]
  ): Promise<PtyProcessInfo[]> {
    return this.ownerRecovery.listProcesses(opts)
  }

  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    return this.ownerRecovery.hasProvenWslPty(id, expectedIncarnationId)
  }

  async getDefaultShell(): Promise<string> {
    return this.fallback.getDefaultShell()
  }

  async getProfiles(): Promise<{ name: string; path: string }[]> {
    return this.fallback.getProfiles()
  }

  onData = (callback: (payload: PtyDataEvent) => void): (() => void) =>
    this.listeners.onData(callback)

  onBackgroundStreamEvent(callback: (payload: PtyBackgroundStreamEvent) => void): () => void {
    return combineUnsubscribes(
      this.allProviders().flatMap((provider) => provider.onBackgroundStreamEvent?.(callback) ?? [])
    )
  }

  // Forward daemon endpoint failures so every affected pane can recover (STA-2373).
  onWriteUnavailable(callback: (payload: { id: string }) => void): () => void {
    return combineUnsubscribes(
      this.allDaemonAdapters().map((adapter) => adapter.onWriteUnavailable(callback))
    )
  }

  onReplay(callback: (payload: { id: string; data: string }) => void): () => void {
    const unsubscribes = this.allProviders().map((provider) => provider.onReplay(callback))
    let active = true
    const trackedUnsubscribe = (): void => {
      if (!active) {
        return
      }
      active = false
      const idx = this.unsubscribers.indexOf(trackedUnsubscribe)
      if (idx !== -1) {
        this.unsubscribers.splice(idx, 1)
      }
      combineUnsubscribes(unsubscribes)()
    }
    this.unsubscribers.push(trackedUnsubscribe)
    return trackedUnsubscribe
  }

  onExit = (callback: Parameters<IPtyProvider['onExit']>[0]): (() => void) =>
    this.listeners.onExit(callback)

  ackColdRestore(sessionId: string): void {
    this.freshSpawns.clearFallbackColdRestore(sessionId)
    findDaemonAdapter(this.sessionProviders, this.allDaemonAdapters(), sessionId)?.ackColdRestore(
      sessionId
    )
  }

  clearTombstone(sessionId: string): void {
    findDaemonAdapter(this.sessionProviders, this.allDaemonAdapters(), sessionId)?.clearTombstone(
      sessionId
    )
  }

  async reconcileOnStartup(validWorktreeIds: Set<string>): Promise<{
    alive: string[]
    killed: string[]
  }> {
    return await this.ownerRecovery.reconcileOnStartup(validWorktreeIds)
  }

  dispose(): void {
    this.freshSpawns.clearAllFallbackColdRestores()
    this.disposeProviderOnly()
    for (const adapter of this.allDaemonAdapters()) {
      adapter.dispose()
    }
  }

  disposeProviderOnly(): void {
    combineUnsubscribes(this.unsubscribers.splice(0))()
  }

  async shutdownFallbackSessions(isCanceled: () => boolean = () => false): Promise<number> {
    return shutdownDegradedFallbackSessions(this.sessionProviders, this.fallback, isCanceled)
  }

  getSessionIdsRoutedTo(route: 'current-daemon' | 'fallback'): string[] {
    const target = route === 'fallback' ? this.fallback : this.current
    return listProviderSessionIds(this.sessionProviders, target)
  }

  fanoutCurrentDaemonSyntheticExits(
    code: number,
    exit: { replacedByRestart?: true; cause?: TerminalExitCause } = {}
  ): void {
    for (const id of this.getSessionIdsRoutedTo('current-daemon')) {
      this.ownerRecovery.forgetRoute(id)
      // Restart also kills listed sessions the adapter never tracked as active.
      this.listeners.emitExit({ id, code, ...exit })
    }
  }

  async disconnectOnly(): Promise<void> {
    this.disposeProviderOnly()
    await Promise.all(this.allDaemonAdapters().map((adapter) => adapter.disconnectOnly()))
  }

  getCurrentAdapter(): DaemonPtyAdapter {
    return this.current
  }

  getLegacyAdapters = (): readonly DaemonPtyAdapter[] => this.legacy

  getAllAdapters(): readonly DaemonPtyAdapter[] {
    return this.isCurrentUnavailable ? this.legacy : this.allDaemonAdapters()
  }

  protected providerFor(sessionId: string): IPtyProvider {
    const routed = this.sessionProviders.get(sessionId)
    return routed ?? this.findProviderForExistingSession(sessionId) ?? this.fallback
  }

  private findProviderForExistingSession(sessionId: string): IPtyProvider | null {
    return adoptOwningProvider(this.sessionProviders, this.allProviders(), sessionId)
  }

  private allProviders(): IPtyProvider[] {
    return [this.fallback, ...this.allDaemonAdapters()]
  }

  private allDaemonAdapters = (): DaemonPtyAdapter[] => [this.current, ...this.legacy]
}
