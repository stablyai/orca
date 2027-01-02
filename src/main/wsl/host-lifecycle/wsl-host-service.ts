/**
 * Persist WSL hosts and connect them. A stopped distro boots only for an explicit
 * Add/Connect, or when the user switches to one of its workspaces. After a confirmed stop the host is
 * parked: polls and visible work keep it down until the user acts or the distro runs again.
 */
import type { WslHostConnectRequest } from './connecting/wsl-host-connect-request'
import { wakeWslHost } from './connecting/wsl-host-focus-reachability'
import { connectWslHostsAtLaunch, isFinalLaunchFailure } from './connecting/wsl-host-launch-connect'
import { ensureWslHostForRuntimeCall } from './connecting/wsl-host-runtime-call'
import { forgetWslHostSwitchOffStateRead, wslHostFocusRefused } from './wsl-host-switch-off-gate'
import { closeWslHostsOnSwitchOff } from './wsl-host-switch-off-disconnect'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type {
  WslHostAddResult,
  WslHostDistro,
  WslHostServerStop,
  WslHostStatus
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type {
  WslHostConnector,
  WslHostServiceDependencies
} from './connecting/wsl-host-connector-contract'
import { WslHostRequestedReconnects } from './connecting/wsl-host-requested-reconnect'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import {
  saveWslHostConnection,
  readWslHostRecordsQuietly,
  toWslHostStatus
} from './connecting/wsl-host-connection-record'
import { sameWslDistro, wslHostRunRefusal } from './add-and-remove/wsl-host-add-admission'
import type { WslOrcadConnection } from '../orcad/connection/wsl-orcad-connection-types'
import { WslHostAdds } from './add-and-remove/wsl-host-adds'
import type { WslHostAddRequest } from './add-and-remove/wsl-host-registration'
import { connectWslHostForUser, mayRunAsPairedWslAccount } from './connecting/wsl-host-user-connect'
import { WslHostStatusBoard } from './wsl-host-status-board'
import { WslHostVisibleWork } from './connecting/wsl-host-visible-work'
import { withWslHostIds } from './wsl-host-records'
import { wslHolderKeepPolicy } from './wsl-orphan-holder-release'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { removeWslHostServer } from './add-and-remove/wsl-host-removal'
import {
  noteWslHostAddResult,
  noteWslHostSetUp,
  noteWslHostSetupError
} from './setup-failures/wsl-host-setup-failures'
import type { WslOrcadConnectionStatus } from '../orcad/connection/wsl-orcad-connection-status'

export class WslHostService {
  private connector: WslHostConnector | null = null
  private readonly board = new WslHostStatusBoard((status) => this.deps.publish(status))
  private readonly visible = new WslHostVisibleWork(this.board, () => this.connector)
  private readonly parked = new Set<string>()
  private readonly removing = new Set<string>()
  private readonly readyGenerations = new Map<string, number>()
  // Invalidate in-flight Adds when disabled so they cannot later publish ready hosts.
  private disableGeneration = 0
  private readonly connectionChanges = new Map<string, object>()

  private readonly requestedReconnects = new WslHostRequestedReconnects({
    deps: () => this.deps,
    connector: () => this.connector,
    record: (environmentId) => this.recordForEnvironment(environmentId),
    status: (environmentId) => this.board.get(environmentId),
    mayWake: (record) => this.mayWake(record),
    parked: this.parked
  })

  private readonly adds: WslHostAdds

  constructor(private readonly deps: WslHostServiceDependencies) {
    this.adds = new WslHostAdds({
      deps,
      wsl: () => this.wsl,
      disableGeneration: () => this.disableGeneration,
      recordForDistro: (distro) => this.recordForDistro(distro),
      recordForEnvironment: (environmentId) => this.recordForEnvironment(environmentId),
      setReady: (record, connection) =>
        this.setStatus(record, { state: 'ready', census: null }, connection),
      keep: (environmentId) => this.connect(environmentId, { withdrawPendingRemoval: true })
    })
  }

  /** Two-phase so the connector's `onChange` can call back into this service. */
  attach(connector: WslHostConnector): void {
    this.connector = connector
  }

  private get wsl(): WslHostConnector {
    if (!this.connector) {
      throw new Error('WSL hosts are not available on this computer.')
    }
    return this.connector
  }

  /** The connections' `onChange`: persist what moved, then tell the UI. */
  async handleConnectionChange(
    distro: string,
    connection: WslOrcadConnection | null,
    status: WslOrcadConnectionStatus
  ): Promise<void> {
    if (status.state === 'ready') {
      void noteWslHostSetUp(distro)
    }
    const key = wslDistroHolderKey(distro)
    const change = {}
    this.connectionChanges.set(key, change)
    if (status.state === 'ready') {
      this.readyGenerations.set(key, (this.readyGenerations.get(key) ?? 0) + 1)
    }
    const current = () => this.connectionChanges.get(key) === change
    const record = await this.recordForDistro(distro)
    if (!record || !current()) {
      // An Add's connect has no host yet; its dialog alone hears what the connect waits for.
      return this.deps.publishAddProgress?.(distro, status)
    }
    await saveWslHostConnection(this.deps, record, { get: () => connection })
    if (!current()) {
      return
    }
    if (status.state === 'distro-stopped') {
      this.parked.add(record.environmentId)
    } else if (status.state === 'ready' || status.state === 'idle') {
      // Idle (a restarted distro with nothing visible) runs; like an idle stop, it parks nothing.
      this.parked.delete(record.environmentId)
    }
    this.setStatus(record, status, connection)
    if (status.state === 'ready' && connection) {
      this.deps.ready(record.environmentId, record.distro)
    }
  }

  getStatuses(): WslHostStatus[] {
    return this.board.list()
  }

  /** Hears every change to what `getStatuses` returns. */
  onStatusesChanged(listener: () => void): () => void {
    return this.board.onChanged(listener)
  }

  async listDistros(): Promise<WslHostDistro[]> {
    return withWslHostIds(await this.wsl.listDistros(), await this.records())
  }

  async add(args: WslHostAddRequest): Promise<WslHostAddResult> {
    return noteWslHostAddResult(args.distro, await this.adds.add(args))
  }

  /** `forget` drops the host without contacting its distro (CLI `environment forget`). */
  async remove(environmentId: string, forget = false): Promise<WslHostServerStop> {
    const record = await this.recordForEnvironment(environmentId)
    if (!record) {
      throw new Error('This server is not a WSL host.')
    }
    // Block reconnect from visible work, liveness and calls before stopping; a failed removal
    // must leave the host usable and allow another attempt.
    this.removing.add(environmentId)
    const removal = await removeWslHostServer(
      this.deps.userDataPath(),
      this.connector,
      record,
      forget
    ).finally(() => this.removing.delete(environmentId))
    if (!removal.removed) {
      this.setStatus((await this.recordForEnvironment(environmentId)) ?? record, {
        state: 'closed'
      })
      return removal.serverStop
    }
    this.visible.delete(environmentId)
    this.parked.delete(environmentId)
    this.requestedReconnects.reset(environmentId)
    forgetWslHostSwitchOffStateRead(environmentId)
    this.connectionChanges.delete(wslDistroHolderKey(record.distro))
    this.board.delete(environmentId)
    await this.deps.removed(environmentId)
    return removal.serverStop
  }

  /**
   * The setting governs new work only (Stage 1): turning it off refuses an add still in flight,
   * but saved hosts keep serving their projects, as in serve-only. Turning it on boots nothing.
   * Once the bridge is offline, off means off: connected hosts disconnect.
   */
  async enabledChanged(enabled: boolean): Promise<void> {
    this.disableGeneration += enabled ? 0 : 1
    await closeWslHostsOnSwitchOff(enabled, this.connector, await this.records(), this.board)
  }

  /**
   * The user asked for this host: may boot its distro. An intent retries or forces an update, or
   * restarts the server as a WSL host. Only the user's own Connect or Add withdraws an unfinished
   * Remove; any other caller is refused.
   */
  async connect(
    environmentId: string,
    { withdrawPendingRemoval = false, ...options }: WslHostConnectRequest = {}
  ): Promise<void> {
    const record = await this.recordForEnvironment(environmentId)
    if (!record) {
      throw new Error('This server is not a WSL host.')
    }
    if (!options.background && !options.noBoot) {
      this.requestedReconnects.reset(environmentId)
    }
    const { deps, removing, parked, board } = this
    const port = { deps, connector: this.wsl, removing, parked, board }
    const failedBefore = board.get(environmentId)?.state === 'failed'
    await this.requestedReconnects
      .holdDuring(environmentId, () =>
        connectWslHostForUser(port, record, { ...options, withdrawPendingRemoval })
      )
      .catch((error: unknown) => {
        // At app start this may join the launch connect, whose retry then counts.
        if (!options.background || failedBefore || isFinalLaunchFailure(error)) {
          this.noteConnectFailed(record, error, options.background === true)
        }
        throw error
      })
  }

  /** The user's Disconnect, which leaves the server and its liveness watch alone. */
  readonly disconnectedByUser = (id: string): void => this.board.endUserStart(id)

  /** A runtime call (a poll, a fetch) never boots a distro; see ensureWslHostForRuntimeCall. */
  async ensureForRuntimeCall(
    environmentId: string,
    isVisible: () => boolean = () => this.visible.has(environmentId),
    wake = false,
    background = false,
    personAsked = false
  ): Promise<void> {
    const record = await this.recordForEnvironment(environmentId)
    await ensureWslHostForRuntimeCall(environmentId, {
      record,
      connector: this.connector,
      deps: this.deps,
      removing: this.removing,
      parked: this.parked,
      isVisible,
      readyGeneration: () =>
        (record && this.readyGenerations.get(wslDistroHolderKey(record.distro))) || 0,
      retireConnectionChange: (distro) => this.connectionChanges.delete(wslDistroHolderKey(distro)),
      publishStopped: (record) =>
        this.setStatus(record, { state: 'distro-stopped', terminals: 'exited', recovering: false }),
      publishReady: (record, connection) =>
        this.setStatus(record, { state: 'ready', census: null }, connection),
      retry: () => this.ensureForRuntimeCall(environmentId),
      reconnectRequested: () => this.reconnectRequested(environmentId),
      wake,
      background,
      personAsked
    })
  }

  /** A person's request for a host whose server is down: one capped no-boot attempt, never a start. */
  reconnectRequested(environmentId: string, evenIdleStopped = false): Promise<boolean> {
    return this.requestedReconnects.reconnect(environmentId, evenIdleStopped)
  }

  /**
   * A workspace on this host became active: the user switched to it, or a launch restored it. That
   * is navigation, never a start: it re-checks a park and connects only to a running distro; a
   * stopped one is published stopped, so its panes show Start. Start and a new terminal boot it.
   */
  async focusHost(environmentId: string | null, automatic = false): Promise<void> {
    const record = environmentId ? await this.recordForEnvironment(environmentId) : null
    const gate = { deps: this.deps, ready: this.readyGenerations }
    if (!record || !this.mayWake(record) || wslHostFocusRefused(gate, record)) {
      return
    }
    this.parked.delete(record.environmentId)
    // The focused workspace's work is visible even before the window re-reports it.
    // Switching to it wakes a host Orca stopped idle (#46567); a workspace Orca opened itself never does.
    // Refused (stopped, settling, unconfirmed): the published status tells the panes.
    this.ensureForRuntimeCall(record.environmentId, () => true, !automatic).catch(() => {})
  }

  /** An enabled automation came due with the host off; boots the distro once, lifting a park. */
  async wakeForAutomation(environmentId: string): Promise<void> {
    const record = await this.recordForEnvironment(environmentId)
    if (record && this.connector && this.mayWake(record)) {
      await wakeWslHost(this.connector, record, this.parked)
    }
  }

  /** A host whose Remove is pending is never woken, by focus or by a due automation. */
  private mayWake(record: WslHostDeploymentRecord): boolean {
    return (
      !record.pendingStop &&
      Boolean(this.connector) &&
      this.canRun() &&
      !this.removing.has(record.environmentId)
    )
  }

  /** Whether the host's server answers through this process now; never starts a stopped distro. */
  async isConnected(environmentId: string): Promise<boolean> {
    const record = await this.recordForEnvironment(environmentId)
    return record && this.connector
      ? (await this.connector.reachability(record.distro, environmentId)) === 'available'
      : false
  }

  /** Re-saves the live connection's pairing and ports, which the deployment link overlays onto. */
  readonly resaveConnection = async (environmentId: string): Promise<void> => {
    const record = await this.recordForEnvironment(environmentId)
    await saveWslHostConnection(this.deps, record, this.connector)
  }

  /** Whether anything may still be started for this distro (spawn guard). */
  async isKnownDistro(distro: string): Promise<boolean> {
    return this.adds.isAdding(distro) || (await this.recordForDistro(distro)) !== null
  }

  private noteConnectFailed(
    { environmentId, distro }: WslHostDeploymentRecord,
    error: unknown,
    background: boolean
  ): void {
    const stillWanted = async (): Promise<boolean> => {
      const record = await this.recordForEnvironment(environmentId)
      return (
        record !== null &&
        !record.pendingStop &&
        !this.removing.has(environmentId) &&
        this.deps.isEnabled() &&
        !this.connector?.get(distro) &&
        !(background && isRuntimeEnvironmentManuallyDisconnected(environmentId))
      )
    }
    void noteWslHostSetupError(distro, error, { stillWanted })
  }

  /** Hosts with open work across windows; this never connects anything by itself. */
  readonly setVisibleWork = (ids: readonly string[]): void => this.visible.set(ids, this.removing)

  async hasUserVisibleWork(distro: string): Promise<boolean> {
    const record = await this.recordForDistro(distro)
    // Liveness needs visible demand, an enabled gate and no removal in progress.
    const id = record?.environmentId
    return id && !record.pendingStop
      ? this.canRun() && this.visible.has(id) && !this.removing.has(id)
      : false
  }

  /**
   * Startup: keep the holders a previous run left for its hosts, without booting anything. A
   * holder for a distro that is no longer a host (a failed add or remove), or any holder while
   * hosts are off, would keep its distro running forever, so it is released.
   */
  async start(): Promise<void> {
    if (!this.connector) {
      return
    }
    // An unfinished Remove shows as such from launch; nothing reconnects it.
    const pending = (await this.records()).filter((record) => record.pendingStop)
    pending.forEach((record) => this.setStatus(record, { state: 'closed' }))
    await this.connector.adoptHolders(
      wslHolderKeepPolicy({
        userDataPath: this.deps.userDataPath(),
        keepHostHolders: this.canRun(),
        isAdding: (distro) => this.adds.isAdding(distro)
      })
    )
  }

  /** #49559: once, after start() and first paint. Connects opted-in running hosts; boots none. */
  async connectRunningHostsAtLaunch(): Promise<void> {
    if (this.connector) {
      await connectWslHostsAtLaunch({
        deps: this.deps,
        connector: this.connector,
        records: () => this.records(),
        mayWake: (record) => this.mayWake(record),
        status: (environmentId) => this.board.get(environmentId),
        publish: (record, status, connection) => this.setStatus(record, status, connection),
        connectFailed: (record, error) => {
          if (!mayRunAsPairedWslAccount(record, error)) {
            this.noteConnectFailed(record, error, true)
          }
        },
        onStatusesChanged: (listener) => this.board.onChanged(listener)
      })
    }
  }

  /** What the UI shows before offering any WSL host action. */
  hasServerFiles(): boolean {
    return this.deps.hasServerFiles()
  }

  private canRun(): boolean {
    return wslHostRunRefusal(this.deps) === null
  }

  async dispose(): Promise<void> {
    this.connectionChanges.clear()
    await this.connector?.dispose()
  }

  private setStatus(
    record: WslHostDeploymentRecord,
    status: WslOrcadConnectionStatus,
    connection: WslOrcadConnection | null = null
  ): void {
    if (status.state === 'distro-stopped') {
      this.connectionChanges.delete(wslDistroHolderKey(record.distro))
    }
    if (status.state === 'ready') {
      const key = wslDistroHolderKey(record.distro)
      this.readyGenerations.set(key, (this.readyGenerations.get(key) ?? 0) + 1)
    }
    this.requestedReconnects.noteState(record.environmentId, status.state)
    this.board.set(toWslHostStatus(record, status, connection))
  }

  private async records(): Promise<WslHostDeploymentRecord[]> {
    return await readWslHostRecordsQuietly(this.deps.userDataPath())
  }

  private async recordForDistro(distro: string): Promise<WslHostDeploymentRecord | null> {
    return (await this.records()).find((record) => sameWslDistro(record.distro, distro)) ?? null
  }

  /** The registered WSL host behind an environment; null for any other environment. */
  async recordForEnvironment(environmentId: string): Promise<WslHostDeploymentRecord | null> {
    return (await this.records()).find((record) => record.environmentId === environmentId) ?? null
  }
}
