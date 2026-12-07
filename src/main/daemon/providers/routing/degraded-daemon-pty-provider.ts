import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { shutdownRoutedDegradedSession } from './daemon-routed-session-shutdown'
import { terminateResolvedDaemonSession } from '../../server/daemon-fenced-termination'
import type { PtyFencedTerminationRequest } from '../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { combineUnsubscribes } from './combine-unsubscribes'
import { DegradedDaemonListeners } from './degraded-daemon-listeners'
import { shutdownDegradedFallbackSessions } from './degraded-daemon-fallback-shutdown'
import { inspectPtyProviderProcess } from '../../../providers/pty/process-inspection'
import type {
  IPtyProvider,
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions,
  PtySpawnOptions
} from '../../../providers/pty/provider-contract'
import type { PtyBackgroundStreamEvent, PtyDataEvent } from '../../../providers/pty/events'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  adoptOwningProvider,
  attachDaemonOwnedSession,
  findDaemonAdapter,
  listProviderSessionIds
} from './degraded-daemon-session-routing'
import { DegradedDaemonFreshSpawnRouter } from './degraded-daemon-fresh-spawn-routing'
import { DegradedDaemonOwnerRecovery } from './degraded-daemon-owner-recovery'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'

export class DegradedDaemonPtyProvider implements IPtyProvider {
  readonly isDegraded = true

  private current: DaemonPtyAdapter
  private legacy: DaemonPtyAdapter[]
  /** Runs terminals in this process, so they die with it. */
  readonly fallback: IPtyProvider
  /** False while the current daemon failed startup and must stay out of inventory. */
  private currentAvailable: boolean
  private sessionProviders = new Map<string, IPtyProvider>()
  private freshSpawns: DegradedDaemonFreshSpawnRouter
  private ownerRecovery: DegradedDaemonOwnerRecovery
  private unsubscribers: (() => void)[] = []
  private readonly listeners = new DegradedDaemonListeners()

  constructor(opts: {
    current: DaemonPtyAdapter
    legacy: DaemonPtyAdapter[]
    fallback: IPtyProvider
    currentAvailable?: boolean
    probeCurrentDaemonSpawn?: () => Promise<boolean>
  }) {
    this.current = opts.current
    this.legacy = opts.legacy
    this.fallback = opts.fallback
    this.currentAvailable = opts.currentAvailable ?? true
    const probeCurrentDaemonSpawn = opts.probeCurrentDaemonSpawn
    this.freshSpawns = new DegradedDaemonFreshSpawnRouter(
      opts.current,
      opts.fallback,
      this.sessionProviders,
      probeCurrentDaemonSpawn ? () => this.noteCurrentProbe(probeCurrentDaemonSpawn) : null
    )
    this.ownerRecovery = new DegradedDaemonOwnerRecovery(
      () => this.allProviders(),
      () => this.allDaemonAdapters(),
      this.sessionProviders,
      (spawnOpts) => this.freshSpawns.spawn(spawnOpts)
    )

    // Why: current is omitted from inventory until its probe succeeds, but its events must already flow.
    for (const provider of [this.fallback, this.current, ...this.legacy]) {
      this.unsubscribers.push(
        provider.onData((payload) => this.listeners.emitData(payload)),
        provider.onExit((payload) => {
          this.ownerRecovery.forgetRoute(payload.id)
          this.listeners.emitExit(payload)
        })
      )
    }
    this.unsubscribers.push(...this.ownerRecovery.subscribeIdentityChanges())
  }

  async discoverDaemonSessions(): Promise<void> {
    await this.ownerRecovery.discoverRoutes()
  }

  get routesFreshSpawnsToLocalProvider(): true | undefined {
    return this.freshSpawns.routesToFallback
  }

  recoverFreshSpawnRouting = (): Promise<boolean> => this.freshSpawns.recover()

  supportsGitCredentialGuardHost = (id?: string): boolean =>
    this.freshSpawns.supportsGitGuardHost(id)

  canProvideAuthoritativeBufferSnapshot = (id: string): boolean =>
    this.freshSpawns.canProvideSnapshot(id)

  spawn = (opts: PtySpawnOptions): Promise<PtySpawnResult> => this.ownerRecovery.spawn(opts)

  attach = (id: string): ReturnType<IPtyProvider['attach']> =>
    attachDaemonOwnedSession(this.providerFor(id), this.fallback, id)

  hasPty(id: string): boolean {
    const mapped = this.sessionProviders.get(id)
    return mapped ? (mapped.hasPty?.(id) ?? true) : this.findProviderForExistingSession(id) !== null
  }

  getPtyAvailability = (id: string): boolean | null =>
    this.providerFor(id).getPtyAvailability?.(id) ?? null

  async probePtyLiveness(id: string): Promise<boolean | null> {
    const mapped = this.sessionProviders.get(id)
    if (mapped && (mapped.hasPty?.(id) ?? true)) {
      return true
    }
    return await this.ownerRecovery.probe(id)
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

  write = (id: string, data: string): boolean | void => this.providerFor(id).write(id, data)

  async writeWithSettlement(id: string, data: string): Promise<WriteSettlement> {
    return await this.providerFor(id).writeWithSettlement(id, data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.providerFor(id).resize(id, cols, rows)
  }

  pauseProducer = (id: string): void => this.providerFor(id).pauseProducer?.(id)

  resumeProducer = (id: string): void => this.providerFor(id).resumeProducer?.(id)

  setPtyBackgrounded(id: string, background: boolean): void {
    this.providerFor(id).setPtyBackgrounded?.(id, background)
  }

  shutdown = (id: string, opts: Parameters<IPtyProvider['shutdown']>[1]) =>
    shutdownRoutedDegradedSession(id, opts, this.providerFor(id), this.sessionProviders)

  async sendSignal(id: string, signal: string): Promise<void> {
    await this.providerFor(id).sendSignal(id, signal)
  }

  getCwd = async (id: string): Promise<string> => this.providerFor(id).getCwd(id)

  getInitialCwd = async (id: string): Promise<string> => this.providerFor(id).getInitialCwd(id)

  async getAppliedSize(id: string): Promise<{ cols: number; rows: number } | null> {
    return (await this.providerFor(id).getAppliedSize?.(id)) ?? null
  }

  async getBufferSnapshot(
    id: string,
    opts?: PtyProviderBufferSnapshotOptions
  ): Promise<PtyProviderBufferSnapshot | null> {
    return (await this.providerFor(id).getBufferSnapshot?.(id, opts)) ?? null
  }

  supportsVisibleProjectionSnapshot(id: string): boolean {
    return this.providerFor(id).supportsVisibleProjectionSnapshot?.(id) === true
  }

  clearBuffer = (id: string): Promise<void> => this.providerFor(id).clearBuffer(id)
  resetInputModes = (id: string): Promise<void> => this.providerFor(id).resetInputModes(id)

  async reportFocusLost(id: string): Promise<void> {
    await this.providerFor(id).reportFocusLost?.(id)
  }

  async requestRepaint(id: string): Promise<void> {
    await this.providerFor(id).requestRepaint?.(id)
  }

  async closeStartupQueryAuthority(id: string): Promise<number> {
    return (await this.providerFor(id).closeStartupQueryAuthority?.(id)) ?? 0
  }

  setColorQueryReplyColors: IPtyProvider['setColorQueryReplyColors'] = (colors) =>
    this.allProviders().forEach((provider) => provider.setColorQueryReplyColors?.(colors))

  acknowledgeDataEvent(id: string, charCount: number): void {
    this.providerFor(id).acknowledgeDataEvent(id, charCount)
  }

  async hasChildProcesses(id: string): Promise<boolean> {
    return this.providerFor(id).hasChildProcesses(id)
  }

  async getForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).getForegroundProcess(id)
  }
  // Foreground proof follows only an established route; other inspections keep their shipped unfenced shape.
  supportsForegroundObservation = (id: string) => this.ownerRecovery.observesForeground(id)
  inspectProcess(id: string, options?: Parameters<typeof inspectPtyProviderProcess>[2]) {
    const forwarded =
      options?.foregroundOnly === true || options?.runningWorkSinceMs !== undefined
        ? options
        : undefined
    return this.hasPty(id) || options?.includeUnattached === true
      ? inspectPtyProviderProcess(this.providerFor(id), id, forwarded)
      : Promise.reject(new Error('terminal_gone'))
  }
  async confirmForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).confirmForegroundProcess?.(id) ?? null
  }
  async confirmShellForeground(id: string): Promise<boolean> {
    return (await this.providerFor(id).confirmShellForeground?.(id)) ?? false
  }

  serialize = async (ids: string[]): Promise<string> => this.fallback.serialize(ids)

  revive = async (state: string): Promise<void> => this.fallback.revive(state)

  async listProcesses(
    opts?: Parameters<IPtyProvider['listProcesses']>[0]
  ): Promise<PtyProcessInfo[]> {
    return this.ownerRecovery.listProcesses(opts)
  }

  getDefaultShell = async (): Promise<string> => this.fallback.getDefaultShell()

  async getProfiles(): Promise<{ name: string; path: string }[]> {
    return this.fallback.getProfiles()
  }

  onData = (callback: (payload: PtyDataEvent) => void): (() => void) =>
    this.listeners.onData(callback)

  onBackgroundStreamEvent(callback: (payload: PtyBackgroundStreamEvent) => void): () => void {
    return combineUnsubscribes(
      this.subscriptionProviders().flatMap(
        (provider) => provider.onBackgroundStreamEvent?.(callback) ?? []
      )
    )
  }

  // Forward daemon endpoint failures so every affected pane can recover (STA-2373).
  onWriteUnavailable(callback: (payload: { id: string }) => void): () => void {
    return combineUnsubscribes(
      this.subscriptionAdapters().map((adapter) => adapter.onWriteUnavailable(callback))
    )
  }

  onReplay(callback: (payload: { id: string; data: string }) => void): () => void {
    const unsubscribes = this.subscriptionProviders().map((provider) => provider.onReplay(callback))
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
    this.disposeProviderOnly()
    for (const adapter of this.allDaemonAdapters()) {
      adapter.dispose()
    }
  }

  disposeProviderOnly = (): void => combineUnsubscribes(this.unsubscribers.splice(0))()

  async shutdownFallbackSessions(): Promise<number> {
    return shutdownDegradedFallbackSessions(this.sessionProviders, this.fallback)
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

  getLegacyAdapters(): readonly DaemonPtyAdapter[] {
    return this.legacy
  }

  getAllAdapters(): readonly DaemonPtyAdapter[] {
    return this.allDaemonAdapters()
  }

  private providerFor(sessionId: string): IPtyProvider {
    return (
      this.sessionProviders.get(sessionId) ??
      this.findProviderForExistingSession(sessionId) ??
      this.fallback
    )
  }

  private findProviderForExistingSession(sessionId: string): IPtyProvider | null {
    return adoptOwningProvider(this.sessionProviders, this.allProviders(), sessionId)
  }

  private allProviders(): IPtyProvider[] {
    return [this.fallback, ...this.allDaemonAdapters()]
  }

  private noteCurrentProbe(probe: () => Promise<boolean>): Promise<boolean> {
    return probe().then((available) => {
      if (available) {
        this.currentAvailable = true
      }
      return available
    })
  }

  // Why: a current daemon that failed startup must not mark legacy inventory incomplete.
  private allDaemonAdapters = (): DaemonPtyAdapter[] =>
    this.currentAvailable ? [this.current, ...this.legacy] : [...this.legacy]

  // Why: subscriptions must cover the current daemon even while it is excluded from inventory.
  private subscriptionAdapters = (): DaemonPtyAdapter[] => [this.current, ...this.legacy]

  private subscriptionProviders = (): IPtyProvider[] => [
    this.fallback,
    ...this.subscriptionAdapters()
  ]
}
