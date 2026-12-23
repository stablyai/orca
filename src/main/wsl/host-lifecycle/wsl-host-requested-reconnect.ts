/** A person's own request reconnects a host whose distro runs but whose server or bridge is down. */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { readWslDistroRegistryIdShared } from '../discovery/wsl-distro-registry-id'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { isWslHostIdleStopped } from './wsl-host-idle-stop'

/** Attempts a crashing server gets before only a stable run or the user on this computer adds more. */
export const REQUESTED_RECONNECT_ATTEMPTS = 3
export const REQUESTED_RECONNECT_STABLE_MS = 60_000
/** Inside a relayed call's budget; a slower connect goes on and serves the next call. */
const CALLER_WAIT_MS = 20_000

// Something else already connects the host, or its distro stopped.
const UNTOUCHED_STATES: ReadonlySet<WslHostStatus['state']> = new Set([
  'connecting',
  'reconnecting',
  'distro-stopped'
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
  private readonly inFlight = new Map<string, Promise<boolean>>()
  private readonly attempts = new Map<string, number>()
  private readonly readySince = new Map<string, number>()
  /** Connects the service runs, counted per host. */
  private readonly serviceConnects = new Map<string, number>()

  constructor(private readonly port: RequestedReconnectPort) {}

  /** Whether the host answers now. One attempt at a time per host; concurrent callers join it. */
  async reconnect(environmentId: string): Promise<boolean> {
    let pending = this.inFlight.get(environmentId)
    if (!pending) {
      pending = this.attempt(environmentId)
        .catch((error: unknown) => {
          console.warn(`[wsl-hosts] Could not reconnect ${environmentId} for a request:`, error)
          return false
        })
        .finally(() => this.inFlight.delete(environmentId))
      this.inFlight.set(environmentId, pending)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const waitedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), CALLER_WAIT_MS)
    })
    return Promise.race([pending, waitedOut]).finally(() => clearTimeout(timer))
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

  /** The user connected the host on this computer, or removed it. */
  reset(environmentId: string): void {
    this.attempts.delete(environmentId)
    this.readySince.delete(environmentId)
  }

  private async attempt(environmentId: string): Promise<boolean> {
    const connector = this.port.connector()
    const record = await this.port.record(environmentId)
    if (!connector || !record || !this.mayReconnect(connector, record)) {
      return false
    }
    const { distro } = record
    const reachability = await connector.reachability(distro, environmentId)
    if (reachability !== 'unreachable') {
      return reachability === 'available'
    }
    if (!(await this.isSameDistro(record))) {
      return false
    }
    // Read again: a Remove, a switch-off or the user's own Connect may have landed meanwhile.
    const current = await this.port.record(environmentId)
    if (!current || !this.mayReconnect(connector, current) || !this.takeAttempt(environmentId)) {
      return false
    }
    await connector.connect(distro, { noBoot: true, background: true, requireInstalled: true })
    // Only while it still shows ready: a crash during the connect must not count as a stable run.
    if (this.port.status(environmentId)?.state === 'ready') {
      this.noteState(environmentId, 'ready')
    }
    return (await connector.reachability(distro, environmentId)) === 'available'
  }

  private mayReconnect(connector: WslHostConnector, record: WslHostDeploymentRecord): boolean {
    const { environmentId } = record
    const status = this.port.status(environmentId)
    return (
      this.port.deps().isEnabled() &&
      this.port.mayWake(record) &&
      record.connectOnLaunch !== false &&
      !this.port.parked.has(environmentId) &&
      !isWslHostIdleStopped(environmentId) &&
      !status?.deferredUpdate &&
      !(status && UNTOUCHED_STATES.has(status.state)) &&
      !this.serviceConnects.has(environmentId) &&
      !connector.isConnecting(record.distro) &&
      !connector.isSettling(record.distro)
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

  private takeAttempt(environmentId: string): boolean {
    this.endReadyRun(environmentId)
    const used = this.attempts.get(environmentId) ?? 0
    if (used >= REQUESTED_RECONNECT_ATTEMPTS) {
      return false
    }
    this.attempts.set(environmentId, used + 1)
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
