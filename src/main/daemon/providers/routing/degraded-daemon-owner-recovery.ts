import { combineUnsubscribes } from './combine-unsubscribes'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'
import {
  inspectPtyProviderProcess,
  type PtyProcessInspectionOptions
} from '../../../providers/pty/process-inspection'

export class DegradedDaemonOwnerRecovery {
  private readonly attachResolver: DaemonSessionOwnerResolver<IPtyProvider>
  private readonly livenessResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>

  constructor(
    providers: readonly IPtyProvider[],
    private readonly daemonAdapters: DaemonPtyAdapter[],
    private readonly routes: Map<string, IPtyProvider>,
    private readonly spawnFresh: (opts: PtySpawnOptions) => Promise<PtySpawnResult>
  ) {
    this.attachResolver = new DaemonSessionOwnerResolver(providers, routes)
    this.livenessResolver = new DaemonSessionOwnerResolver(daemonAdapters, routes)
  }

  resolveFencedOwner = (id: string, incarnationId: string) =>
    this.attachResolver.resolveTermination(id, incarnationId)

  spawn = async (opts: PtySpawnOptions): Promise<PtySpawnResult> => {
    if (opts.attachOnly && opts.sessionId) {
      return await this.attachResolver.spawnAttachOnly({ ...opts, sessionId: opts.sessionId })
    }
    const result = await this.spawnFresh(opts)
    const provider = this.routes.get(result.id)
    if (provider && !result.exitedBeforeSpawnReply) {
      this.recordRoute(result.id, provider, result.incarnationId)
    }
    return result
  }

  observesForeground = (id: string): boolean =>
    this.routes.get(id)?.supportsForegroundObservation?.(id) === true

  getVerifiedRoute = (id: string): IPtyProvider | undefined =>
    this.attachResolver.getVerifiedRoute(id)

  async inspectShellLifecycle(id: string, options: PtyProcessInspectionOptions) {
    const owner = this.getVerifiedRoute(id)
    if (!owner) {
      throw new Error('terminal_gone')
    }
    const incarnation = this.attachResolver.getRouteIncarnation(id)
    const result = await inspectPtyProviderProcess(owner, id, options)
    if (
      this.getVerifiedRoute(id) !== owner ||
      this.attachResolver.getRouteIncarnation(id) !== incarnation
    ) {
      throw new Error('terminal_handle_stale')
    }
    return result
  }
  hasProvenWslPty = (id: string, expectedIncarnationId?: string): boolean =>
    this.attachResolver.hasProvenWslPty(id, expectedIncarnationId)

  probe = async (sessionId: string): Promise<boolean | null> =>
    await this.livenessResolver.probe(sessionId)

  discoverRoutes = async (): Promise<boolean> => await this.attachResolver.discoverRoutes()

  async listProcesses(
    opts?: Parameters<IPtyProvider['listProcesses']>[0]
  ): Promise<PtyProcessInfo[]> {
    const ids = opts?.targetOwnerOnly ? opts.ptyIds : undefined
    // Only established routes skip owner resolution; stop and liveness proofs never take this path.
    if (!ids || ids.some((id) => !this.routes.has(id))) {
      return this.attachResolver.listProcesses(opts)
    }
    const owners = new Set(ids.map((id) => this.routes.get(id)!))
    const rows = await Promise.all(
      [...owners].map(async (owner) =>
        (
          await owner.listProcesses({
            ptyIds: ids.filter((id) => this.routes.get(id) === owner),
            targetOwnerOnly: true
          })
        ).filter((row) => ids.includes(row.id) && this.routes.get(row.id) === owner)
      )
    )
    return rows.flat()
  }

  async reconcileOnStartup(validWorktreeIds: Set<string>): Promise<{
    alive: string[]
    killed: string[]
  }> {
    const alive: string[] = []
    const killed: string[] = []
    const aliveProviders = new Map<string, Set<DaemonPtyAdapter>>()
    for (const adapter of this.daemonAdapters.slice()) {
      const result = await adapter.reconcileOnStartup(validWorktreeIds)
      if (!this.daemonAdapters.includes(adapter)) {
        continue
      }
      for (const id of result.alive) {
        alive.push(id)
        const providers = aliveProviders.get(id) ?? new Set<DaemonPtyAdapter>()
        providers.add(adapter)
        aliveProviders.set(id, providers)
      }
      killed.push(...result.killed)
    }
    for (const id of new Set([...alive, ...killed])) {
      const providers = aliveProviders.get(id)
      if (providers?.size === 1) {
        this.recordRoute(id, providers.values().next().value!)
      } else {
        this.forgetRoute(id)
      }
    }
    return { alive, killed }
  }

  recordRoute(sessionId: string, provider: IPtyProvider, incarnationId?: string): void {
    this.attachResolver.recordRoute(sessionId, provider, incarnationId)
    const adapter = this.daemonAdapters.find((candidate) => candidate === provider)
    if (adapter) {
      this.livenessResolver.recordRoute(sessionId, adapter, incarnationId)
    }
  }

  forgetRoute(sessionId: string): void {
    this.attachResolver.forgetRoute(sessionId)
    this.livenessResolver.forgetRoute(sessionId)
  }

  /** Leaves a daemon that never started out of every owner lookup, which it would fail. */
  withhold(adapter: DaemonPtyAdapter): void {
    this.daemonAdapters.splice(this.daemonAdapters.indexOf(adapter), 1)
    this.attachResolver.dropProvider(adapter)
    this.livenessResolver.dropProvider(adapter)
  }

  admit(adapter: DaemonPtyAdapter): void {
    this.daemonAdapters.push(adapter)
    this.attachResolver.addProvider(adapter)
    this.livenessResolver.addProvider(adapter)
  }

  subscribe(
    providers: IPtyProvider[],
    legacy: DaemonPtyAdapter[],
    adopt: ((adapter: DaemonPtyAdapter) => void) | undefined,
    data: Parameters<IPtyProvider['onData']>[0],
    exit: Parameters<IPtyProvider['onExit']>[0]
  ): () => void {
    const subscriptions = new Map(providers.map((p) => [p, [p.onData(data), p.onExit(exit)]]))
    for (const adapter of this.daemonAdapters.slice()) {
      const listeners = subscriptions.get(adapter)!
      if (adapter.onDaemonIdentityChanged) {
        listeners.push(
          adapter.onDaemonIdentityChanged(() => {
            this.attachResolver.invalidateProvider(adapter)
            this.livenessResolver.invalidateProvider(adapter)
          })
        )
      }
      if (!legacy.includes(adapter)) {
        continue
      }
      const release = (retained: boolean) => {
        combineUnsubscribes(listeners)()
        subscriptions.delete(adapter)
        legacy.splice(legacy.indexOf(adapter), 1)
        this.daemonAdapters.splice(this.daemonAdapters.indexOf(adapter), 1)
        this.attachResolver.dropProvider(adapter, true)
        this.livenessResolver.dropProvider(adapter, true)
        if (retained && adopt) {
          adopt(adapter)
        } else {
          void adapter.disconnectOnly().catch(() => {})
        }
      }
      if (adapter.isRetainedForChats?.()) {
        release(true)
      } else if (adapter.onLegacyReleased) {
        listeners.push(adapter.onLegacyReleased(release))
      }
    }
    return () => subscriptions.forEach((listeners) => combineUnsubscribes(listeners)())
  }
}
