/** One in-memory connection per distro: C4 launch, C5 stdio bridge and loopback-rewritten pairing. Rebind when topod moves ports; C7 persists onChange results. */
import type {
  WslTopodConnection,
  WslTopodConnectionDependencies
} from './wsl-topod-connection-types'
import {
  assertWslDistroMayStart,
  isQuietConnectFailure,
  WslTopodConnectionSupersededError,
  WslTopodLaunchDeferredError,
  joinUnlessRefused
} from './wsl-topod-connection-errors'
import type { WslHostUpdateIntent } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import {
  wslConnectFailedStatus,
  wslAddProgressReporter,
  type WslTopodConnectionStatus
} from './wsl-topod-connection-status'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { defaultWslTopodEnvironmentId, deployAndLaunchWslTopod } from './wsl-topod-deploy'
import type { WslTopodLaunch } from './wsl-topod-launch-contract'
import { createWslTopodHostTransport } from './wsl-topod-host-transport'
import { resolveWslTopodPairing } from './wsl-topod-pairing-identity'
import * as pairing from './wsl-topod-connect-pairing'
import { trackWslTopodHostEnvironment } from './wsl-topod-host-environments'
import { listenWslTopodStdioBridgeOnPreferredPort } from './wsl-topod-stdio-bridge'
import { refreshedWslTopodConnection } from './wsl-topod-connection-refresh'
import { wslConnectDeploySpawns } from './wsl-topod-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  gateTransportOnBackgroundStops
} from './wsl-topod-background-stop-fences'

export type WslTopodConnectOptions = pairing.WslConnectPairingOptions & {
  environmentId?: string
  label?: string
  /** Rebinds a port a persisted pairing offer already names; 0 or absent picks a free one. */
  localPort?: number
  intent?: WslHostUpdateIntent
  signal?: AbortSignal
  /** What `onChange` reports while this connect runs and once it is ready (liveness recovery). */
  status?: WslTopodConnectStatus
  /** E9 no-boot reconnect: refuse unless this confirms the distro runs, right before any spawn. */
  requireRunning?: (distro: string) => Promise<boolean>
}

type WslTopodConnectStatus = { pending: WslTopodConnectionStatus; ready: WslTopodConnectionStatus }

const CONNECTING: WslTopodConnectionStatus = { state: 'connecting' }
const READY: WslTopodConnectionStatus = { state: 'ready', census: null }

type ActiveWslTopodConnection = {
  connection: WslTopodConnection
  forward: StartedPortForward
}

type InFlightWslTopodConnect = { promise: Promise<WslTopodConnection>; noBoot: boolean }

export class WslTopodConnectionManager {
  private readonly active = new Map<string, ActiveWslTopodConnection>()
  private readonly inFlight = new Map<string, InFlightWslTopodConnect>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly dependencies: WslTopodConnectionDependencies = {}) {}

  /** Joins a connect already running for this distro rather than racing a second bridge. */
  ensure(distro: string, options: WslTopodConnectOptions = {}): Promise<WslTopodConnection> {
    const name = distro.trim()
    if (!name) {
      return Promise.reject(new Error('A WSL distro name is required'))
    }
    const key = wslDistroHolderKey(name)
    const pending = this.inFlight.get(key)
    if (pending) {
      if (pairing.joinsPendingConnect(options) && (!pending.noBoot || options.requireRunning)) {
        return joinUnlessRefused(pending.promise, options, () => this.ensure(distro, options))
      }
      // Update/Force needs its own deploy, and a connect that may boot can't ride on one that may
      // not (it would refuse a stopped distro the user asked for); run after it instead.
      const generation = this.generation(key)
      return pending.promise
        .catch(() => {})
        .then(() => {
          if (this.generation(key) !== generation) {
            throw new WslTopodConnectionSupersededError(name)
          }
          return this.ensure(distro, options)
        })
    }
    const status = options.status ?? { pending: CONNECTING, ready: READY }
    // Unchanged live refresh stays quiet; liveness recovery must publish.
    // A no-boot connect may be refused quietly, so it must not leave the row on "Connecting";
    // an explicit status (liveness recovery) is still published.
    if (options.status || (!this.active.has(key) && !options.requireRunning)) {
      this.dependencies.onChange?.(name, this.get(name), status.pending)
    }
    const operation = this.connect(name, key, options, status).catch((error: unknown) => {
      // Liveness owns reconnect status; superseded and no-boot-refused connects publish nothing.
      if (!options.status && !isQuietConnectFailure(error)) {
        const deferral = error instanceof WslTopodLaunchDeferredError ? error.launch : null
        const failed = wslConnectFailedStatus(errorMessage(error), deferral)
        this.dependencies.onChange?.(name, this.get(name), failed)
      }
      throw error
    })
    const tracked: Promise<WslTopodConnection> = operation.finally(() => {
      if (this.inFlight.get(key)?.promise === tracked) {
        this.inFlight.delete(key)
      }
    })
    this.inFlight.set(key, { promise: tracked, noBoot: Boolean(options.requireRunning) })
    return tracked
  }

  /** Prefer persisted enrollment; only unrecorded hosts fall back to their live connection offer. */
  private async enrolledOffer(key: string, environmentId: string): Promise<PairingOffer | null> {
    const current = this.active.get(key)?.connection
    return (
      (await this.dependencies.getPairingOffer?.(environmentId)) ??
      (current?.environmentId === environmentId ? parsePairingCode(current.pairingOffer) : null)
    )
  }

  get(distro: string): WslTopodConnection | null {
    return this.active.get(wslDistroHolderKey(distro))?.connection ?? null
  }

  /** A connect is running for this distro, so `get` may still name the server it replaces. */
  isConnecting(distro: string): boolean {
    return this.inFlight.has(wslDistroHolderKey(distro))
  }

  /** Liveness reports a status change for a distro, with whatever connection it has now. */
  publish(distro: string, status: WslTopodConnectionStatus): void {
    this.dependencies.onChange?.(distro, this.get(distro), status)
  }

  list(): WslTopodConnection[] {
    return [...this.active.values()].map((entry) => entry.connection)
  }

  async close(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    this.generations.set(key, this.generation(key) + 1)
    const entry = this.active.get(key)
    if (!entry) {
      return
    }
    await this.drop(key, entry)
    this.dependencies.onChange?.(entry.connection.distro, null, { state: 'closed' })
  }

  /**
   * Ends the loopback listener but keeps the published status: once topod idled out or the distro
   * stopped, any dial to it would spawn wsl.exe and boot the distro again.
   */
  async retireListener(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const entry = this.active.get(key)
    // A user connect in flight owns the next entry; retiring it would undo that connect.
    if (entry && !this.inFlight.has(key)) {
      await this.drop(key, entry)
    }
  }

  /** Retires one bridge; unlike close, a connect queued behind it still runs. */
  private async drop(key: string, entry: ActiveWslTopodConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      this.active.delete(key)
    }
    await entry.forward.close()
    trackWslTopodHostEnvironment(entry.connection, null)
  }

  async dispose(): Promise<void> {
    const keys = new Set([...this.active.keys(), ...this.inFlight.keys()])
    await Promise.all([...keys].map((key) => this.close(key)))
  }

  private generation(key: string): number {
    return this.generations.get(key) ?? 0
  }

  private async connect(
    distro: string,
    key: string,
    options: WslTopodConnectOptions,
    status: WslTopodConnectStatus
  ): Promise<WslTopodConnection> {
    // Taken before any await, so a close during the running-list read still supersedes this.
    const generation = this.generation(key)
    const stillCurrent = (): boolean => this.generation(key) === generation
    await assertWslDistroMayStart(distro, options.requireRunning, stillCurrent)
    const environmentId = options.environmentId ?? defaultWslTopodEnvironmentId(distro)
    const label = options.label ?? distro
    const target = { kind: 'wsl', id: environmentId, distro, label } as const
    const transport =
      this.dependencies.createTransport?.(target) ?? createWslTopodHostTransport({ target })
    const spawns = wslConnectDeploySpawns(distro, transport, this.dependencies, options)
    // Past a dial killed unasked (a terminate's first sign), a background connect proves it runs.
    const assertLive = async (): Promise<void> => {
      if (!stillCurrent()) {
        throw new WslTopodConnectionSupersededError(distro)
      }
      spawns.fence?.assertNotStopped()
      await assertBackgroundStillRunning(distro)
    }
    // Only a connect that showed "Connecting" says what it waits for and which step it is on.
    const quietProgress = Boolean(options.status || options.requireRunning)
    // A no-boot connect stays fenced until it ends: its listener's dials (pairing check) and a
    // pairing repair spawn wsl.exe after the deploy, and a stop heard then must refuse them (E9).
    try {
      // Relaunch stopped topod on each connect so distro restarts recover.
      const launch = await (this.dependencies.deployAndLaunch ?? deployAndLaunchWslTopod)(distro, {
        environmentId,
        label,
        intent: options.intent,
        pastLiveTerminals: options.pastLiveTerminals,
        pairedOffer: options.freshPairing ? null : await this.enrolledOffer(key, environmentId),
        signal: options.signal,
        ...wslAddProgressReporter((pending) => {
          if (!quietProgress && !this.active.has(key) && stillCurrent()) {
            this.dependencies.onChange?.(distro, null, pending)
          }
        }),
        ...spawns.options
      })
      if (launch.outcome === 'deferred') {
        throw new WslTopodLaunchDeferredError(launch)
      }
      await assertLive()
      const current = this.active.get(key)
      const enrolled = () => this.enrolledOffer(key, environmentId)
      const { paired, recovery, verifyIdentity } = await pairing.wslConnectPairing(
        this.dependencies,
        options,
        { environmentId, distro, enrolled }
      )
      if (
        current &&
        current.connection.remotePort === launch.port &&
        current.connection.environmentId === environmentId
      ) {
        const pairingOffer = await resolveWslTopodPairing(
          launch,
          current.connection.localPort,
          paired,
          verifyIdentity,
          recovery
        ).catch(async (error: unknown) => {
          // Retire the rejected bridge or publishing its stale token would overwrite pairing repaired by the gate.
          await this.drop(key, current)
          throw error
        })
        // A refused check dial reads as an unanswered bridge, which alone would not fail this.
        await assertLive()
        const announce = options.status ? status.ready : null
        return this.refreshOffer(key, current, launch, pairingOffer, announce)
      }
      // Port changes invalidate the old bridge; reuse its local port, else the recorded one, when possible.
      const preferredLocalPort =
        current?.connection.localPort ??
        options.localPort ??
        (await this.dependencies.recordedLocalPort?.(environmentId)) ??
        0
      if (current) {
        await this.drop(key, current)
        this.dependencies.onChange?.(distro, null, status.pending)
      }
      // Every dial (check, pairing, census, panes) honors a background sequence's held fence.
      const forward = await listenWslTopodStdioBridgeOnPreferredPort(
        gateTransportOnBackgroundStops(transport, distro),
        {
          environmentId,
          distro,
          remotePort: launch.port,
          localPort: preferredLocalPort,
          label: `Topo server in WSL: ${label}`
        },
        this.dependencies.listen
      )
      try {
        await assertLive()
        const pairingOffer = await resolveWslTopodPairing(
          launch,
          forward.entry.localPort,
          paired,
          verifyIdentity,
          recovery
        )
        await assertLive()
        const entry: ActiveWslTopodConnection = {
          forward,
          connection: {
            distro,
            environmentId,
            localPort: forward.entry.localPort,
            remotePort: launch.port,
            fullVersion: launch.fullVersion,
            pid: launch.pid,
            linuxUser: launch.linuxUser,
            defaultLinuxUser: launch.defaultLinuxUser,
            pairingOffer,
            deferredUpdate: launch.deferredUpdate ?? null,
            close: () => this.closeEntry(key, entry)
          }
        }
        this.active.set(key, entry)
        trackWslTopodHostEnvironment(entry.connection, entry.connection)
        this.dependencies.onChange?.(distro, entry.connection, status.ready)
        return entry.connection
      } catch (error) {
        await forward.close()
        throw error
      }
    } finally {
      spawns.dispose()
    }
  }

  private refreshOffer(
    key: string,
    entry: ActiveWslTopodConnection,
    launch: Extract<WslTopodLaunch, { outcome: 'ready' }>,
    pairingOffer: string,
    /** Reported even when nothing changed; null stays quiet then. */
    announce: WslTopodConnectionStatus | null
  ): WslTopodConnection {
    const refreshed = refreshedWslTopodConnection(entry.connection, launch, pairingOffer)
    if (refreshed) {
      entry.connection = refreshed
      this.active.set(key, entry)
    }
    trackWslTopodHostEnvironment(entry.connection, entry.connection)
    if (refreshed || announce) {
      this.dependencies.onChange?.(entry.connection.distro, entry.connection, announce ?? READY)
    }
    return entry.connection
  }

  private async closeEntry(key: string, entry: ActiveWslTopodConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      await this.close(key)
    }
  }
}
