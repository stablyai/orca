import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { isAuthError } from '../../ssh/connection/reconnect/ssh-reconnect-error-classification'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { OrcadManagedTunnelTransportProvider } from './orcad-managed-tunnel-transport'
import {
  OrcadManagedTunnelResumeRecovery,
  type OrcadManagedServingCheck,
  type OrcadManagedTunnelProbe,
  type OrcadManagedTunnelResumeOptions
} from './orcad-managed-tunnel-resume'
import type { HungStartRecovery } from './orcad-hung-start-recovery'
import type { OrcadManagedServing } from './orcad-managed-serving'
import {
  activeTunnelMatches,
  managedTunnelRelease,
  dropActiveOrcadTunnel,
  managedTunnelStillPaired,
  recordActiveOrcadTunnel,
  resolveManagedTunnelBinding,
  supersededTunnelError,
  type ActiveOrcadTunnel
} from './orcad-managed-tunnel-active'
import { checkManagedTunnelServing, type OrcadTunnelServing } from './orcad-managed-tunnel-serving'
import type { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from './orcad-managed-tunnel-identity'
import { UNBINDABLE_LOCAL_PORT_CODES } from './orcad-managed-tunnel-local-port'
import {
  environmentForwardChecks,
  forwardToVerifiedOrcad,
  readPublishedPortBeforeRedial,
  PERSISTED_PORT_TARGETING,
  type OrcadManagedTunnelTargeting,
  type OrcadTunnelStartChecks
} from './orcad-managed-tunnel-target'

type OrcadManagedTunnelDependencies = {
  getConnectionManager: () => SshConnectionManager | null
  getTargetStore: () => ReturnType<typeof getSshTargetRegistryStore>
  forwardManager?: SshPortForwardManager
  probeTunnel?: OrcadManagedTunnelProbe
  targeting?: OrcadManagedTunnelTargeting
  /** Start proven-stopped servers after a fresh forward opens. */
  ensureServing?: OrcadManagedServingCheck
}

type RefusedLiveRebuild = Pick<
  ActiveOrcadTunnel,
  'connection' | 'transportGeneration' | 'pairingRevision'
> & { error: Error }

/** Refusals a redial must not keep probing the host for; SSH reconnecting or a request tries again. */
function isStandingRebuildRefusal(error: unknown): error is Error {
  return (
    error instanceof OrcadManagedIdentityError ||
    error instanceof OrcadManagedPairingRejectedError ||
    (error instanceof Error && UNBINDABLE_LOCAL_PORT_CODES.has(error.cause))
  )
}

/** Another server answered; the paired one may still publish its port. */
function isForeignPortRefusal(error: Error): boolean {
  return error instanceof OrcadManagedIdentityError && error.kind === 'foreign-port'
}

export class OrcadManagedTunnelManager {
  private readonly active = new Map<string, ActiveOrcadTunnel>()
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly ownershipGenerations = new Map<string, number>()
  // Only unattended redials consult this; a request always builds.
  private readonly refusedLiveRebuilds = new Map<string, RefusedLiveRebuild>()
  // Track in-flight build targets so Disconnect can supersede unrecorded forwards.
  private readonly buildTargets = new Map<string, string>()
  private readonly forwards: SshPortForwardManager
  private readonly resumeRecovery: OrcadManagedTunnelResumeRecovery
  private readonly targeting: OrcadManagedTunnelTargeting
  private managerGeneration = 0

  constructor(private readonly dependencies: OrcadManagedTunnelDependencies) {
    this.forwards =
      dependencies.forwardManager ??
      new SshPortForwardManager({}, [new OrcadManagedTunnelTransportProvider()])
    this.targeting = dependencies.targeting ?? PERSISTED_PORT_TARGETING
    this.resumeRecovery = new OrcadManagedTunnelResumeRecovery({
      active: this.active,
      forwards: this.forwards,
      getConnectionManager: dependencies.getConnectionManager,
      getManagerGeneration: () => this.managerGeneration,
      getTargetStore: dependencies.getTargetStore,
      inFlight: this.inFlight,
      ownershipGenerations: this.ownershipGenerations,
      probeTunnel: dependencies.probeTunnel,
      targeting: this.targeting,
      checkServing: (environment) => this.checkServing(environment)
    })
    this.forwards.setCallbacks({
      onForwardClosed: (entry) => {
        for (const [environmentId, active] of this.active) {
          if (active.forwardId === entry.id) {
            this.active.delete(environmentId)
          }
        }
      }
    })
  }

  ensure(
    environment: KnownRuntimeEnvironment,
    resolveCurrent: () =>
      | KnownRuntimeEnvironment
      | null
      | Promise<KnownRuntimeEnvironment | null> = () => environment,
    retryJoined = true
  ): Promise<void> {
    if (!getRuntimeSshAccess(environment)) {
      return Promise.resolve()
    }
    const pending = this.inFlight.get(environment.id)
    if (pending) {
      // Retry joined runs cancelled by another caller; authentication failures remain authoritative.
      return pending.catch((error: unknown) =>
        retryJoined && !(error instanceof Error && isAuthError(error))
          ? this.ensure(environment, resolveCurrent, false)
          : Promise.reject(error)
      )
    }
    return this.trackBuild(environment.id, this.ensureManagedTunnel(environment, resolveCurrent))
  }

  private trackBuild(environmentId: string, build: Promise<void>): Promise<void> {
    const operation = build.finally(() => {
      if (this.inFlight.get(environmentId) === operation) {
        this.inFlight.delete(environmentId)
      }
    })
    this.inFlight.set(environmentId, operation)
    return operation
  }

  private liveConnection(environment: KnownRuntimeEnvironment): SshConnection | null {
    const access = getRuntimeSshAccess(environment)
    const connection =
      access && this.dependencies.getConnectionManager()?.getConnection(access.sshTargetId)
    // System SSH has no client here: its forward makes a login of its own.
    return connection?.getClient() && connection.getState().status === 'connected'
      ? connection
      : null
  }

  /** Also with nobody asking: a start that hangs is replaced, a stopped server is not started. */
  async recoverHungStartOverLiveSsh(
    environment: KnownRuntimeEnvironment
  ): Promise<HungStartRecovery> {
    const connection = this.liveConnection(environment)
    if (!connection || this.inFlight.has(environment.id)) {
      return { recovered: false }
    }
    const { deployment, target } = resolveManagedTunnelBinding(environment, this.dependencies)
    const { recoverHungOrcadStart } = await import('./orcad-hung-start-recovery')
    return recoverHungOrcadStart({
      environment,
      target,
      connection,
      remotePort: deployment.remotePort
    })
  }

  /** For a redial nobody asked for: never connects SSH, signs in or starts a stopped server. */
  async rebuildOverLiveSsh(
    environment: KnownRuntimeEnvironment,
    resolveCurrent: () => Promise<KnownRuntimeEnvironment | null>
  ): Promise<void> {
    const connection = this.liveConnection(environment)
    if (!connection) {
      return
    }
    const transportGeneration = connection.getConnectGeneration()
    const pairingRevision = environment.pairingRevision ?? environment.createdAt
    const remembered = this.refusedLiveRebuilds.get(environment.id)
    const refused =
      remembered?.connection === connection &&
      remembered.transportGeneration === transportGeneration &&
      remembered.pairingRevision === pairingRevision
        ? remembered.error
        : undefined
    if (
      // A build under way may itself wait on the control socket that is asking.
      this.inFlight.has(environment.id) ||
      (refused && !isForeignPortRefusal(refused))
    ) {
      return
    }
    try {
      await this.trackBuild(
        environment.id,
        this.ensureManagedTunnel(environment, resolveCurrent, {
          liveConnection: connection,
          refused
        })
      )
    } catch (error) {
      if (error === refused) {
        return
      }
      if (isStandingRebuildRefusal(error)) {
        this.refusedLiveRebuilds.set(environment.id, {
          connection,
          transportGeneration,
          pairingRevision,
          error
        })
      }
      throw error
    }
  }

  async rebuild(
    environment: KnownRuntimeEnvironment,
    resolveCurrent: () =>
      | KnownRuntimeEnvironment
      | null
      | Promise<KnownRuntimeEnvironment | null> = () => environment
  ): Promise<void> {
    await this.inFlight.get(environment.id)?.catch(() => undefined)
    const active = this.active.get(environment.id)
    if (active) {
      await dropActiveOrcadTunnel(this.active, this.forwards, environment.id, active)
    }
    await this.ensure(environment, resolveCurrent)
  }

  async start(
    environmentId: string,
    target: SshTarget,
    connection: SshConnection,
    remotePort: number,
    checks: OrcadTunnelStartChecks = {}
  ): Promise<number> {
    if (!target.generation) {
      throw new Error('Managed Orca SSH target has no registration generation.')
    }
    this.buildTargets.set(environmentId, target.id)
    const managerGeneration = this.managerGeneration
    const ownershipGeneration = (this.ownershipGenerations.get(environmentId) ?? 0) + 1
    const transportGeneration = connection.getConnectGeneration()
    const stillCurrent = (): boolean =>
      this.managerGeneration === managerGeneration &&
      this.ownershipGenerations.get(environmentId) === ownershipGeneration &&
      connection.getConnectGeneration() === transportGeneration
    await this.release.replace(environmentId)
    if (!stillCurrent()) {
      throw supersededTunnelError()
    }
    const forward = await forwardToVerifiedOrcad({
      targetId: target.id,
      connection,
      forwards: this.forwards,
      localPort: 0,
      label: 'Orca on this host',
      remotePort,
      rereadRemotePort: checks.rereadRemotePort,
      verify: checks.verify,
      stillCurrent
    })
    // Teardown may occur between the build's last check and recording its forward.
    if (!forward || !stillCurrent()) {
      await (forward && this.forwards.removeForwardAndWait(forward.id))
      throw supersededTunnelError()
    }
    this.refusedLiveRebuilds.delete(environmentId)
    recordActiveOrcadTunnel(this.active, environmentId, forward, {
      connection,
      preferredPort: checks.preferredPort ?? remotePort,
      sshTargetGeneration: target.generation,
      targetId: target.id,
      transportGeneration
    })
    return forward.localPort
  }

  private readonly release = managedTunnelRelease(
    this.active,
    this.ownershipGenerations,
    () => this.managerGeneration,
    (id) => this.forwards.removeForwardAndWait(id)
  )
  readonly close = this.release.close
  readonly captureClose = this.release.captureClose

  async closeTarget(targetId: string): Promise<void> {
    const environmentIds = new Set([...this.buildTargets.keys(), ...this.active.keys()])
    const carried = [...environmentIds].filter(
      (id) => this.buildTargets.get(id) === targetId || this.active.get(id)?.targetId === targetId
    )
    // Include unrecorded forwards still starting or checking identity.
    await Promise.all([
      ...carried.map((environmentId) => this.close(environmentId)),
      this.forwards.removeAllForwards(targetId)
    ])
  }

  async shutdown(): Promise<void> {
    this.managerGeneration += 1
    this.active.clear()
    await this.forwards.closeAll()
  }

  dispose(): void {
    this.managerGeneration += 1
    this.active.clear()
    this.inFlight.clear()
    this.ownershipGenerations.clear()
    this.refusedLiveRebuilds.clear()
    this.release.dispose()
    this.buildTargets.clear()
    this.resumeRecovery.dispose()
    this.forwards.dispose()
  }

  async verifyServing(environment: KnownRuntimeEnvironment): Promise<OrcadManagedServing> {
    if (!this.active.has(environment.id)) {
      await this.ensure(environment)
    }
    const serving = await this.checkServing(environment)
    if (serving.rebind) {
      await this.ensure(environment)
    }
    // The new tunnel may reach a different port; its server needs a fresh serving check.
    return serving.rebind && serving.state !== 'started' ? this.checkServing(environment) : serving
  }

  /** Safe during builds: drop moved-port forwards without recursively rebuilding. */
  checkServing(environment: KnownRuntimeEnvironment): Promise<OrcadTunnelServing> {
    return checkManagedTunnelServing({
      environment,
      active: this.active,
      getTarget: (id) => this.dependencies.getTargetStore()?.getTarget(id),
      forwards: this.forwards,
      ensureServing: this.dependencies.ensureServing,
      readPublishedPort: this.targeting.readPublishedPort
    })
  }

  recoverAfterHostResume(options: OrcadManagedTunnelResumeOptions): Promise<void> {
    return this.resumeRecovery.recover(options)
  }

  private async ensureManagedTunnel(
    environment: KnownRuntimeEnvironment,
    resolveCurrent: () => KnownRuntimeEnvironment | null | Promise<KnownRuntimeEnvironment | null>,
    {
      rebound,
      liveConnection,
      refused
    }: { rebound?: true; liveConnection?: SshConnection; refused?: Error } = {}
  ): Promise<void> {
    const { deployment, targetStore, connectionManager, target } = resolveManagedTunnelBinding(
      environment,
      this.dependencies
    )
    this.buildTargets.set(environment.id, target.id)
    const managerGeneration = this.managerGeneration
    const ownershipGeneration = this.ownershipGenerations.get(environment.id) ?? 0
    const expected = { environmentId: environment.id, ...deployment }
    const stillOwned = async (): Promise<() => boolean> => {
      const current = await resolveCurrent()
      return () =>
        this.managerGeneration === managerGeneration &&
        (this.ownershipGenerations.get(environment.id) ?? 0) === ownershipGeneration &&
        managedTunnelStillPaired(environment, current, targetStore.getTarget(target.id), expected)
    }
    const connection = liveConnection ?? (await connectionManager.connect(target))
    if (!(await stillOwned())()) {
      throw supersededTunnelError()
    }
    const transportGeneration = connection.getConnectGeneration()
    const active = this.active.get(environment.id)
    const matching = activeTunnelMatches(active, {
      connection,
      transportGeneration,
      target,
      deployment
    })
    if (matching && (!liveConnection || active?.provenUndialed)) {
      if (active && liveConnection) {
        active.provenUndialed = false
      }
      return
    }
    let publishedPort: number | null = null
    if (matching || refused) {
      publishedPort = await readPublishedPortBeforeRedial(this.targeting, {
        environment,
        target,
        connection
      })
      if (!(await stillOwned())() || connection.getConnectGeneration() !== transportGeneration) {
        throw supersededTunnelError()
      }
      const stillOpen = matching && this.active.get(environment.id) === active
      if (stillOpen && (publishedPort === null || publishedPort === active?.remotePort)) {
        return
      }
      if (refused && publishedPort === null) {
        throw refused
      }
    }
    const checks = await environmentForwardChecks(
      liveConnection ? { ...this.targeting, wakeStoppedServer: undefined } : this.targeting,
      { environment, target, connection }
    )
    if (active && (await stillOwned())()) {
      await dropActiveOrcadTunnel(this.active, this.forwards, environment.id, active)
    }
    if (!(await stillOwned())() || connection.getConnectGeneration() !== transportGeneration) {
      throw supersededTunnelError()
    }
    let proven = false
    const forward = await forwardToVerifiedOrcad({
      targetId: target.id,
      connection,
      forwards: this.forwards,
      localPort: deployment.localPort,
      label: `Orca on ${environment.name}`,
      ...checks,
      ...(publishedPort !== null ? { remotePort: publishedPort } : {}),
      verify: async (localPort) => {
        const identity = await checks.verify(localPort)
        proven = identity.verdict === 'verified'
        return identity
      },
      stillCurrent: async () => {
        const owned = await stillOwned()
        return () => owned() && connection.getConnectGeneration() === transportGeneration
      }
    })
    if (!forward) {
      throw supersededTunnelError()
    }
    this.refusedLiveRebuilds.delete(environment.id)
    recordActiveOrcadTunnel(this.active, environment.id, forward, {
      pairingRevision: environment.pairingRevision ?? environment.createdAt,
      connection,
      preferredPort: deployment.remotePort,
      provenUndialed: proven && !liveConnection,
      sshTargetGeneration: deployment.sshTargetGeneration,
      targetId: target.id,
      transportGeneration
    })
    if (liveConnection) {
      return
    }
    const recorded = this.active.get(environment.id)
    const serving = await this.checkServing(environment)
    if (!(await stillOwned())() || connection.getConnectGeneration() !== transportGeneration) {
      if (recorded) {
        await dropActiveOrcadTunnel(this.active, this.forwards, environment.id, recorded)
      }
      throw supersededTunnelError()
    }
    if (serving.rebind && !rebound) {
      await this.ensureManagedTunnel(environment, resolveCurrent, { rebound: true })
    }
  }
}
