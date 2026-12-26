/** A person's own request reconnects a host whose distro runs but whose server or bridge is down. */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectCount
} from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { orcadLaunchBlockedCause } from '../../managed-server/activation/orcad-launch-blocked'
import { readWslDistroRegistryIdShared } from '../discovery/wsl-distro-registry-id'
import { WslOrcadNotInstalledError } from '../orcad/wsl-orcad-connection-errors'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { isWslHostIdleStopped } from './wsl-host-idle-stop'

/** Attempts a crashing server gets before only a stable run or the user on this computer adds more. */
export const REQUESTED_RECONNECT_ATTEMPTS = 3
export const REQUESTED_RECONNECT_STABLE_MS = 60_000
/** An attempt that started nothing is not counted, so this alone spaces the next one. */
export const REQUESTED_RECONNECT_REFUSED_PAUSE_MS = 30_000
/** Inside a relayed call's budget; a slower connect goes on and serves the next call. */
const CALLER_WAIT_MS = 20_000

const RECOVERY_POLL_MS = 100
const CONNECTING_STATES: ReadonlySet<WslHostStatus['state']> = new Set([
  'connecting',
  'reconnecting'
])

type RequestedReconnectPort = {
  deps: () => Pick<WslHostServiceDependencies, 'isEnabled' | 'readDistroId'>
  connector: () => WslHostConnector | null
  record: (environmentId: string) => Promise<WslHostDeploymentRecord | null>
  status: (environmentId: string) => WslHostStatus | undefined
  /** False while a Remove is pending or running, or no host may run. */
  mayWake: (record: WslHostDeploymentRecord) => boolean
  parked: ReadonlySet<string>
}

export class WslHostRequestedReconnects {
  private readonly inFlight = new Map<string, { result: Promise<boolean> }>()
  private readonly attempts = new Map<string, number>()
  private readonly readySince = new Map<string, number>()
  private readonly refusedAt = new Map<string, number>()
  /** Connects the service runs, counted per host. */
  private readonly serviceConnects = new Map<string, number>()

  constructor(private readonly port: RequestedReconnectPort) {}

  /** Whether the host answers now. One attempt at a time per host; concurrent callers join it. */
  async reconnect(environmentId: string, evenIdleStopped = false): Promise<boolean> {
    let pending = this.inFlight.get(environmentId)
    if (!pending) {
      const run = { result: Promise.resolve(false) }
      const isCurrent = (): boolean => this.inFlight.get(environmentId) === run
      this.inFlight.set(environmentId, run)
      run.result = this.attempt(environmentId, isCurrent, evenIdleStopped)
        .catch((error: unknown) => {
          console.warn(`[wsl-hosts] Could not reconnect ${environmentId} for a request:`, error)
          return false
        })
        .finally(() => {
          if (isCurrent()) {
            this.inFlight.delete(environmentId)
          }
        })
      pending = run
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const waitedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), CALLER_WAIT_MS)
    })
    return Promise.race([pending.result, waitedOut]).finally(() => clearTimeout(timer))
  }

  /** Runs a Connect, Update or Force, steps between its connects included; no request starts another. */
  async holdDuring(environmentId: string, connect: () => Promise<void>): Promise<void> {
    this.serviceConnects.set(environmentId, (this.serviceConnects.get(environmentId) ?? 0) + 1)
    try {
      await connect()
    } finally {
      const left = (this.serviceConnects.get(environmentId) ?? 1) - 1
      if (left > 0) {
        this.serviceConnects.set(environmentId, left)
      } else {
        this.serviceConnects.delete(environmentId)
      }
    }
  }

  noteState(environmentId: string, state: WslHostStatus['state']): void {
    if (state !== 'ready') {
      this.endReadyRun(environmentId)
    } else if (!this.readySince.has(environmentId)) {
      this.readySince.set(environmentId, performance.now())
    }
  }

  /** The user connected the host on this computer, or removed it; an attempt that hangs is dropped. */
  reset(environmentId: string): void {
    this.inFlight.delete(environmentId)
    this.attempts.delete(environmentId)
    this.refusedAt.delete(environmentId)
    this.readySince.delete(environmentId)
  }

  private async attempt(
    environmentId: string,
    isCurrent: () => boolean,
    evenIdleStopped: boolean
  ): Promise<boolean> {
    const connector = this.port.connector()
    const record = await this.port.record(environmentId)
    if (!connector || !record) {
      return false
    }
    const { distro } = record
    const recovery = await this.waitOutRecovery(connector, record, evenIdleStopped)
    if (recovery === 'connected' || (recovery === 'settled' && !isCurrent())) {
      // Someone else's connect ran: its result is the answer, never a second connect.
      return (await connector.reachability(distro, environmentId)) === 'available'
    }
    if (recovery === 'ended' || !this.mayReconnect(connector, record, evenIdleStopped)) {
      return false
    }
    const reachability = await connector.reachability(distro, environmentId)
    // A server that stopped idle may still answer while it exits; the connect waits that out.
    const exiting = reachability === 'available' && isWslHostIdleStopped(environmentId)
    if (reachability !== 'unreachable' && !exiting) {
      return reachability === 'available'
    }
    // The server is gone whatever the status shows, so time shown ready proves no stable run.
    this.readySince.delete(environmentId)
    // Checked before the distro id, whose read can run reg.exe.
    if (!this.hasAttemptLeft(environmentId) || !(await this.isSameDistro(record))) {
      return false
    }
    // Read again: a Remove, Disconnect, switch-off or the user's own Connect may have landed meanwhile.
    const current = await this.port.record(environmentId)
    if (!current || !isCurrent() || !this.mayReconnect(connector, current, evenIdleStopped)) {
      return false
    }
    if (!this.takeAttempt(environmentId)) {
      return false
    }
    await connector
      .connect(distro, { noBoot: true, background: true, requireInstalled: true })
      .catch((error: unknown) => {
        if (isCurrent() && startedNothing(error)) {
          this.refundAttempt(environmentId)
        }
        throw error
      })
    const reconnected = (await connector.reachability(distro, environmentId)) === 'available'
    if (isCurrent()) {
      // Only a server that answers starts a run: a crash during the connect must not count as one.
      this.readySince.delete(environmentId)
      if (reconnected && this.port.status(environmentId)?.state === 'ready') {
        this.noteState(environmentId, 'ready')
      }
    }
    return reconnected
  }

  /** Waits while the host connects or liveness settles an exit, ending at once when the user or a
   *  switch-off rules a reconnect out. */
  private async waitOutRecovery(
    connector: WslHostConnector,
    record: WslHostDeploymentRecord,
    evenIdleStopped: boolean
  ): Promise<'none' | 'settled' | 'connected' | 'ended'> {
    const { environmentId } = record
    const disconnects = runtimeEnvironmentManualDisconnectCount(environmentId)
    const deadline = performance.now() + CALLER_WAIT_MS
    let waited = false
    let connected = false
    for (;;) {
      if (
        !this.isWanted(record, evenIdleStopped) ||
        runtimeEnvironmentManualDisconnectCount(environmentId) !== disconnects
      ) {
        return 'ended'
      }
      const connecting = this.isConnecting(connector, record)
      if (!connecting && !connector.isSettling(record.distro)) {
        return connected ? 'connected' : waited ? 'settled' : 'none'
      }
      if (performance.now() >= deadline) {
        return 'ended'
      }
      waited = true
      connected ||= connecting
      await new Promise((resolve) => setTimeout(resolve, RECOVERY_POLL_MS))
    }
  }

  private isConnecting(connector: WslHostConnector, record: WslHostDeploymentRecord): boolean {
    const status = this.port.status(record.environmentId)
    return (
      (status !== undefined && CONNECTING_STATES.has(status.state)) ||
      this.serviceConnects.has(record.environmentId) ||
      connector.isConnecting(record.distro)
    )
  }

  private isWanted(record: WslHostDeploymentRecord, evenIdleStopped: boolean): boolean {
    const { environmentId } = record
    const status = this.port.status(environmentId)
    return (
      this.port.deps().isEnabled() &&
      this.port.mayWake(record) &&
      record.connectOnLaunch !== false &&
      !isRuntimeEnvironmentManuallyDisconnected(environmentId) &&
      !this.port.parked.has(environmentId) &&
      (evenIdleStopped || !isWslHostIdleStopped(environmentId)) &&
      !status?.deferredUpdate &&
      status?.state !== 'distro-stopped'
    )
  }

  private mayReconnect(
    connector: WslHostConnector,
    record: WslHostDeploymentRecord,
    evenIdleStopped: boolean
  ): boolean {
    const refusedAt = this.refusedAt.get(record.environmentId)
    return (
      this.isWanted(record, evenIdleStopped) &&
      !this.isConnecting(connector, record) &&
      !connector.isSettling(record.distro) &&
      (refusedAt === undefined ||
        performance.now() - refusedAt >= REQUESTED_RECONNECT_REFUSED_PAUSE_MS)
    )
  }

  /** A distro re-imported under the same name is a new one; an unreadable id proves nothing. */
  private async isSameDistro(record: WslHostDeploymentRecord): Promise<boolean> {
    if (!record.distroId) {
      return true
    }
    const read =
      this.port.deps().readDistroId ?? ((distro) => readWslDistroRegistryIdShared(distro))
    return (await read(record.distro).catch(() => null)) === record.distroId
  }

  private refundAttempt(environmentId: string): void {
    this.attempts.set(environmentId, Math.max(0, (this.attempts.get(environmentId) ?? 0) - 1))
    this.refusedAt.set(environmentId, performance.now())
  }

  private hasAttemptLeft(environmentId: string): boolean {
    return (this.attempts.get(environmentId) ?? 0) < REQUESTED_RECONNECT_ATTEMPTS
  }

  private takeAttempt(environmentId: string): boolean {
    if (!this.hasAttemptLeft(environmentId)) {
      return false
    }
    this.attempts.set(environmentId, (this.attempts.get(environmentId) ?? 0) + 1)
    return true
  }

  private endReadyRun(environmentId: string): void {
    const since = this.readySince.get(environmentId)
    this.readySince.delete(environmentId)
    if (since !== undefined && performance.now() - since >= REQUESTED_RECONNECT_STABLE_MS) {
      this.attempts.delete(environmentId)
    }
  }
}

/** Proven to have spawned no server (a launch check, held or fresh, or none installed); any other
 *  failure may have, so it counts. */
function startedNothing(error: unknown): boolean {
  return orcadLaunchBlockedCause(error) !== null || error instanceof WslOrcadNotInstalledError
}
