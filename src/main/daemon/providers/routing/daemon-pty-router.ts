import { DaemonPtyTargetInspection } from './daemon-pty-target-inspection'
import { terminateResolvedDaemonSession } from '../../server/daemon-fenced-termination'
import type { PtyFencedTerminationRequest } from '../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import { reconcileDaemonRouterSessions } from './daemon-router-session-reconciliation'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyAdapterSubscriptionFanout } from './daemon-pty-adapter-subscription-fanout'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtyBackgroundStreamEvent } from '../../../providers/pty/events'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { TerminalProcessInspection as PtyProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { LegacyDaemonExitProof, supportsLegacyDaemonExitProof } from './daemon-legacy-exit-proof'
import { shutdownRoutedDaemonSession } from './daemon-routed-session-shutdown'
import type {
  DaemonPtyRouterDataEvent,
  DaemonPtyRouterExitEvent
} from '../../protocol/daemon-pty-router-events'
import { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'
import { DaemonRouterRetirement } from './daemon-router-retirement'
import { attachOrHold, routeSpawnOrHold } from './daemon-router-newer-daemon-hold'
import { findLegacySessionOwner } from './daemon-router-legacy-owner'
import { retireExitedLegacyAdapter, type ExitedLegacyVerdict } from './daemon-router-exited-legacy'
import { DaemonDrainedLegacyRetirement } from './daemon-router-drained-legacy'
import type { TerminalOscColorQueryReplyColors } from '../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'
import { RoutedPtyProvider } from './routed-pty-provider'

export class DaemonPtyRouter extends RoutedPtyProvider implements IPtyProvider {
  private current: DaemonPtyAdapter
  private legacy: DaemonPtyAdapter[]
  private sessionAdapters = new Map<string, DaemonPtyAdapter>()
  private readonly targetInspection: DaemonPtyTargetInspection
  private readonly ownerResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>
  private readonly subscriptions: DaemonPtyAdapterSubscriptionFanout
  private readonly legacyExitProof = new LegacyDaemonExitProof()
  readonly retirement = new DaemonRouterRetirement(() => this.allAdapters())
  private readonly drainedLegacy: DaemonDrainedLegacyRetirement

  constructor(opts: {
    current: DaemonPtyAdapter
    legacy: DaemonPtyAdapter[]
    onLegacyRetainedForChats?: (adapter: DaemonPtyAdapter) => void
  }) {
    super()
    this.current = opts.current
    // Drop generations that finished retiring during an async restart handoff before mounting them.
    this.legacy = opts.legacy.filter((adapter) => adapter.hasRetiredForIdle?.() !== true)
    for (const adapter of this.allAdapters()) {
      // A close that finds no session asks every daemon this router knows before ending history.
      if (typeof adapter.shareSessionListingWith === 'function') {
        adapter.shareSessionListingWith(() => this.allAdapters())
      }
    }
    this.ownerResolver = new DaemonSessionOwnerResolver(
      this.allAdapters(),
      this.sessionAdapters,
      (adapter, error) => this.retireExitedLegacy(adapter, error) !== 'not-exited'
    )
    this.targetInspection = new DaemonPtyTargetInspection(
      this.allAdapters,
      this.sessionAdapters,
      (id) => this.ownerResolver.getRouteIncarnation(id)
    )
    this.subscriptions = new DaemonPtyAdapterSubscriptionFanout(
      this.allAdapters(),
      // Another generation's exit for a reused ID must not unroute its live owner.
      (id, adapter) => {
        this.ownerResolver.forgetRoute(id, adapter)
        this.drainedLegacy?.noteLegacySessionExited(adapter)
      },
      (adapter) => this.ownerResolver.invalidateProvider(adapter)
    )
    this.drainedLegacy = new DaemonDrainedLegacyRetirement(
      this.current,
      this.legacy,
      this.sessionAdapters,
      this.retirement,
      this.subscriptions,
      this.ownerResolver,
      opts.onLegacyRetainedForChats
    )
    this.legacyExitProof.record(this.legacy)
  }

  /** False when a daemon's sessions could not be listed or a session has no single owner, so routes may be missing. */
  async discoverLegacySessions(): Promise<boolean> {
    this.drainedLegacy.dropAlreadyRetired()
    const complete = await this.ownerResolver.discoverRoutes()
    this.drainedLegacy.dropAlreadyRetired()
    this.legacyExitProof.record(this.legacy)
    this.drainedLegacy.retireAll()
    return complete
  }

  async spawn(opts: PtySpawnOptions): Promise<PtySpawnResult> {
    if (this.retirement.admissionClosed) {
      throw new Error('Terminal daemon is decommissioning')
    }
    // Retirement census must account for spawns that have not published their sessions yet.
    this.retirement.spawnInFlight++
    try {
      if (opts.attachOnly && opts.sessionId) {
        this.drainedLegacy.dropAlreadyRetired()
        return await attachOrHold(opts, opts.sessionId, this.ownerResolver, this.current)
      }
      const adapter =
        (opts.sessionId ? this.sessionAdapters.get(opts.sessionId) : undefined) ??
        (await findLegacySessionOwner(opts, this.current, this.legacy, this.legacyExitProof))
      const target = await routeSpawnOrHold(opts, adapter, this.current, this.ownerResolver)
      const result = await target.spawn(opts)
      if (!result.exitedBeforeSpawnReply) {
        this.ownerResolver.recordRoute(result.id, target, result.incarnationId)
      }
      return result
    } finally {
      this.retirement.spawnInFlight--
      // A no-op while other spawns are still in flight.
      this.drainedLegacy.noteSpawnsDrained()
    }
  }

  requestIdleRetirement: DaemonRouterRetirement['requestIdleRetirement'] = async (...args) => {
    if (process.platform === 'win32') {
      const adapters = this.allAdapters()
      if (!adapters.every(supportsLegacyDaemonExitProof)) {
        return { state: 'unverifiable' }
      }
      const starts = adapters.map((adapter) => adapter.windowsExitProof!.start!)
      const canDispatch = args[1]
      args[1] = () =>
        canDispatch?.() !== false &&
        adapters.every((adapter, i) => adapter.windowsExitProof?.matches(starts[i]))
    }
    const result = await this.retirement.requestIdleRetirement(...args)
    if (process.platform === 'win32' && result.state !== 'retiring') {
      this.drainedLegacy.retireAll(true)
    }
    return result
  }

  releaseIdleRetirementFence(): void {
    this.retirement.releaseFence()
  }

  supportsGitCredentialGuardHost(sessionId?: string): boolean {
    const adapter = sessionId ? this.providerFor(sessionId) : this.current
    return adapter.supportsGitCredentialGuardHost()
  }

  supportsAgentSessionClaims(): boolean {
    // Resumable PTYs can belong to legacy generations, so every route must support claims.
    return this.allAdapters().every((adapter) => adapter.supportsAgentSessionClaims())
  }

  providesAgentSessionOwnerListings(ptyId: string): boolean {
    // Unknown routes cannot make omitted owners authoritative; a preserved daemon may still own the ID.
    return (
      this.ownerResolver.getVerifiedRoute(ptyId)?.providesAgentSessionOwnerListings?.(ptyId) ===
      true
    )
  }

  supportsFencedTermination = (id: string, requireIdle?: true): boolean =>
    this.ownerResolver.getVerifiedRoute(id)?.supportsFencedTermination?.(id, requireIdle) === true

  killFenced = (request: PtyFencedTerminationRequest) =>
    terminateResolvedDaemonSession(request, () =>
      this.ownerResolver.resolveTermination(request.id, request.expectedIncarnationId)
    )

  supportsAgentSessionCreateOperations(): boolean {
    // New sessions route to current; legacy adapters retain existing IDs.
    return this.current.supportsAgentSessionCreateOperations()
  }

  async attach(id: string): ReturnType<IPtyProvider['attach']> {
    return await this.providerFor(id).attach(id)
  }

  hasPty(id: string): boolean {
    const routed = this.sessionAdapters.get(id)
    if (routed) {
      return routed.hasPty(id)
    }
    return this.current.hasPty(id) || this.legacy.some((adapter) => adapter.hasPty(id))
  }

  probePtyLiveness = async (id: string): Promise<boolean | null> => this.ownerResolver.probe(id)

  shutdown = (id: string, opts: Parameters<IPtyProvider['shutdown']>[1]) =>
    shutdownRoutedDaemonSession(
      id,
      opts,
      this.providerFor(id),
      this.current,
      this.sessionAdapters,
      this.ownerResolver
    )
  canProvideAuthoritativeBufferSnapshot = (id: string): boolean =>
    this.providerFor(id).canProvideAuthoritativeBufferSnapshot(id)
  setColorQueryReplyColors = (colors: TerminalOscColorQueryReplyColors): void => {
    for (const adapter of this.allAdapters()) {
      adapter.setColorQueryReplyColors(colors)
    }
  }
  syncDeviceThemes = (deviceId?: string): void =>
    this.allAdapters().forEach((adapter) => adapter.syncDeviceThemes(deviceId))

  supportsForegroundObservation(id: string): boolean {
    return this.targetInspection.supportsForegroundObservation(id)
  }

  async inspectProcess(
    id: string,
    options?: Parameters<DaemonPtyAdapter['inspectProcess']>[1]
  ): Promise<PtyProcessInspection> {
    return this.targetInspection.inspectProcess(id, options)
  }

  async serialize(ids: string[]): Promise<string> {
    return this.current.serialize(ids)
  }

  async revive(state: string): Promise<void> {
    await this.current.revive(state)
  }

  async listProcesses(opts?: Parameters<IPtyProvider['listProcesses']>[0]) {
    // Only an established route skips owner resolution; everyone else keeps complete-inventory proof.
    if (opts?.targetOwnerOnly && opts.ptyIds?.every((id) => this.sessionAdapters.has(id))) {
      return this.targetInspection.listProcesses(opts.ptyIds, opts)
    }
    const processes = await this.ownerResolver.listProcesses(opts)
    this.legacyExitProof.record(this.legacy)
    return processes
  }

  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    return this.ownerResolver.hasProvenWslPty(id, expectedIncarnationId)
  }

  private retireExitedLegacy(adapter: DaemonPtyAdapter, error: unknown): ExitedLegacyVerdict {
    const { current, legacy, legacyExitProof: exitProof, subscriptions } = this
    const args = { adapter, error, current, legacy, exitProof, subscriptions }
    const verdict = retireExitedLegacyAdapter(args)
    if (verdict === 'retired') {
      if (process.platform === 'win32') {
        adapter.settleExitedRetirement()
      }
      this.drainedLegacy.forget(adapter)
    }
    return verdict
  }

  getDefaultShell = (): Promise<string> => this.current.getDefaultShell()
  getProfiles = (): Promise<{ name: string; path: string }[]> => this.current.getProfiles()
  onData = (cb: (payload: DaemonPtyRouterDataEvent) => void): (() => void) =>
    this.subscriptions.onData(cb)

  onBackgroundStreamEvent(callback: (payload: PtyBackgroundStreamEvent) => void): () => void {
    return this.subscriptions.onBackgroundStreamEvent(callback)
  }

  onWriteUnavailable(callback: (payload: { id: string }) => void): () => void {
    return this.subscriptions.onWriteUnavailable(callback)
  }

  onReplay(callback: (payload: { id: string; data: string }) => void): () => void {
    return this.subscriptions.onReplay(callback)
  }

  onExit(callback: (payload: DaemonPtyRouterExitEvent) => void): () => void {
    return this.subscriptions.onExit(callback)
  }

  ackColdRestore(sessionId: string): void {
    this.providerFor(sessionId).ackColdRestore(sessionId)
  }

  clearTombstone(sessionId: string): void {
    this.providerFor(sessionId).clearTombstone(sessionId)
  }

  async reconcileOnStartup(
    validWorktreeIds: Set<string>
  ): Promise<{ alive: string[]; killed: string[] }> {
    const result = await reconcileDaemonRouterSessions(
      this.allAdapters(),
      this.ownerResolver,
      validWorktreeIds
    )
    this.drainedLegacy.retireAll()
    return result
  }

  dispose(): void {
    this.disposeRouterOnly()
    for (const adapter of this.allAdapters()) {
      adapter.dispose()
    }
  }

  // Restart reuses legacy adapters; detach subscriptions without disposing those adapters.
  disposeRouterOnly(): void {
    this.drainedLegacy.dispose()
    this.subscriptions.dispose()
  }

  async disconnectOnly(): Promise<void> {
    this.disposeRouterOnly()
    await Promise.all([...this.allAdapters()].map((adapter) => adapter.disconnectOnly()))
  }

  getCurrentAdapter = (): DaemonPtyAdapter => this.current

  // Preserve array identity while removing exited legacy adapters in place.
  getLegacyAdapters(): readonly DaemonPtyAdapter[] {
    return this.legacy
  }

  getAllAdapters(): readonly DaemonPtyAdapter[] {
    return this.allAdapters()
  }

  protected providerFor(sessionId: string): DaemonPtyAdapter {
    return this.sessionAdapters.get(sessionId) ?? this.current
  }

  private allAdapters = (): DaemonPtyAdapter[] => [this.current, ...this.legacy]
}
