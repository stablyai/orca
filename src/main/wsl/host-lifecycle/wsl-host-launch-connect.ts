/**
 * #49559: at launch, connect each WSL host the user left on (the default) whose distro already
 * runs. One running-list read decides; a stopped or unconfirmed distro is never booted (E9,
 * #20184/#27684). Its host connects once, the next time any read confirms the distro running.
 * Every attempt is a plain no-boot connect with no intent, so it never forces an update, never
 * passes a refused build and never withdraws a Remove.
 */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import { readConfirmedRunningWslDistros } from '../discovery/wsl-background-distro-gate'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { sameWslDistro } from './wsl-host-add-admission'
import { isWslHostIdleStopped } from './wsl-host-idle-stop'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { isNoBootRefusal } from '../orcad/wsl-orcad-connection-errors'
import {
  createLaunchDeferrals,
  createLaunchRetryScheduler,
  isPermanentLaunchError,
  isRetryableDeferredLaunchError,
  loadLaunchRecordOrRetry,
  pairedAsWslHost,
  sameDistroIdentity,
  type DeferLaunchConnect,
  type ScheduleLaunchRetry
} from './wsl-host-launch-retry'

export type WslHostLaunchPort = {
  deps: WslHostServiceDependencies
  connector: WslHostConnector
  /** This profile's records, re-read for every decision: a removed host has none. */
  records: () => Promise<WslHostDeploymentRecord[]>
  /** The focus/automation gate: hosts may run, no Remove is pending or in flight. */
  mayWake: (record: WslHostDeploymentRecord) => boolean
  status: (environmentId: string) => WslHostStatus | undefined
  publish: (
    record: WslHostDeploymentRecord,
    status: WslOrcadConnectionStatus,
    connection?: WslOrcadConnection | null
  ) => void
  onStatusesChanged: (listener: () => void) => () => void
}

export type WslHostLaunchSkip =
  | 'opted-out'
  | 'gated'
  | 'idle-stopped'
  | 'update-pending'
  | 'already-handled'

const CONNECTING: WslOrcadConnectionStatus = { state: 'connecting' }
const READY: WslOrcadConnectionStatus = { state: 'ready', census: null }
const CLOSED: WslOrcadConnectionStatus = { state: 'closed' }
const STOPPED: WslOrcadConnectionStatus = {
  state: 'distro-stopped',
  terminals: 'exited',
  recovering: false
}
// A status that says nothing is connected or connecting, so the launch may still try once.
const RESTING_STATES = new Set<WslHostStatus['state']>(['distro-stopped', 'idle', 'closed'])
// One launch per service: a second call (a re-registered window) attempts nothing.
const launched = new WeakSet<WslHostConnector>()

/** Why the launch leaves this host alone; null when it may try. Spawns nothing. */
export function wslHostLaunchSkip(
  port: Pick<WslHostLaunchPort, 'deps' | 'connector' | 'mayWake' | 'status'>,
  record: WslHostDeploymentRecord,
  allowedFailedStatus?: WslHostStatus
): WslHostLaunchSkip | null {
  if (record.connectOnLaunch === false) {
    return 'opted-out'
  }
  // Turned off in Settings → Remote Orca servers: the row disables Connect, so launch connects nothing.
  if (!port.deps.isEnabled() || !port.mayWake(record)) {
    return 'gated'
  }
  // Orca stopped it idle: only the user wakes it (#46567). A deferral never outlives a Ready, so
  // a host held after one is never re-dialed from here.
  if (isWslHostIdleStopped(record.environmentId)) {
    return 'idle-stopped'
  }
  const status = port.status(record.environmentId)
  const ownFailed =
    allowedFailedStatus !== undefined && status === allowedFailedStatus && status.state === 'failed'
  // An update this run deferred waits on the user's Update or Force, except this launch's own retryable lock block.
  if (status?.deferredUpdate && !ownFailed) {
    return 'update-pending'
  }
  // Something else (a focus, the user's Connect, liveness) already connected or decided it.
  if (
    (status && !RESTING_STATES.has(status.state) && !ownFailed) ||
    port.connector.get(record.distro)
  ) {
    return 'already-handled'
  }
  return null
}

/** Called once after start() and first paint. Reads the running list only if a host is on. */
export async function connectWslHostsAtLaunch(port: WslHostLaunchPort): Promise<void> {
  if (launched.has(port.connector)) {
    return
  }
  launched.add(port.connector)
  let allRecords: WslHostDeploymentRecord[]
  try {
    allRecords = await port.records()
  } catch {
    return
  }
  const candidates = allRecords.filter((record) => !wslHostLaunchSkip(port, record))
  if (candidates.length === 0) {
    return
  }
  const read = await (port.deps.readRunningDistros ?? readConfirmedRunningWslDistros)()
  let scheduleRetry!: ScheduleLaunchRetry
  const defer = createLaunchDeferrals({
    deps: port.deps,
    records: port.records,
    status: port.status,
    onStatusesChanged: port.onStatusesChanged,
    onWake: (record, allowed) =>
      attemptWslHostLaunchConnect(port, record, defer, scheduleRetry, 0, allowed)
  })
  scheduleRetry = launchRetries(port, defer)
  for (const record of candidates) {
    const running =
      read.status === 'confirmed' &&
      read.distros.some((distro) => sameWslDistro(distro, record.distro))
    if (running) {
      await attemptWslHostLaunchConnect(port, record, defer, scheduleRetry, 0)
      continue
    }
    // Re-checked: during the read and earlier hosts' connects, a focus or Connect may have won.
    if (wslHostLaunchSkip(port, record)) {
      continue
    }
    // A failed read is no stop: it proves nothing, so the host keeps its untouched state.
    if (read.status === 'confirmed') {
      port.publish(record, STOPPED)
    }
    defer(record)
  }
}

function launchRetries(port: WslHostLaunchPort, defer: DeferLaunchConnect): ScheduleLaunchRetry {
  const scheduleRetry = createLaunchRetryScheduler({
    status: port.status,
    onStatusesChanged: port.onStatusesChanged,
    onRetry: (record, allowedFailedStatus, nextAttempt) =>
      retryLaunchConnect(port, record, allowedFailedStatus, defer, scheduleRetry, nextAttempt)
  })
  return scheduleRetry
}

async function retryLaunchConnect(
  port: WslHostLaunchPort,
  fallbackRecord: WslHostDeploymentRecord,
  allowedFailedStatus: WslHostStatus | undefined,
  defer: DeferLaunchConnect,
  scheduleRetry: ScheduleLaunchRetry,
  nextAttempt: number
): Promise<void> {
  const record = await loadLaunchRecordOrRetry(
    port.records,
    fallbackRecord,
    nextAttempt,
    allowedFailedStatus,
    scheduleRetry,
    defer
  )
  if (!record || wslHostLaunchSkip(port, record, allowedFailedStatus)) {
    return
  }
  const read = await (port.deps.readRunningDistros ?? readConfirmedRunningWslDistros)()
  const latest = await loadLaunchRecordOrRetry(
    port.records,
    record,
    nextAttempt,
    allowedFailedStatus,
    scheduleRetry,
    defer
  )
  if (!latest || wslHostLaunchSkip(port, latest, allowedFailedStatus)) {
    return
  }
  const running =
    read.status === 'confirmed' &&
    read.distros.some((distro) => sameWslDistro(distro, latest.distro))
  if (!running) {
    if (read.status === 'confirmed') {
      port.publish(latest, STOPPED)
      defer(latest)
      return
    }
    if (!scheduleRetry(latest, nextAttempt, allowedFailedStatus)) {
      defer(latest, allowedFailedStatus)
    }
    return
  }
  await attemptWslHostLaunchConnect(
    port,
    latest,
    defer,
    scheduleRetry,
    nextAttempt,
    allowedFailedStatus
  )
}

/** One no-boot connect that never installs a server; stopped defers, transient errors retry with backoff. */
async function attemptWslHostLaunchConnect(
  port: WslHostLaunchPort,
  fallbackRecord: WslHostDeploymentRecord,
  defer: DeferLaunchConnect,
  scheduleRetry: ScheduleLaunchRetry,
  attempt: number,
  allowedFailedStatus?: WslHostStatus
): Promise<void> {
  const { environmentId } = fallbackRecord
  const retry = (rec: WslHostDeploymentRecord): void => {
    if (!scheduleRetry(rec, attempt, allowedFailedStatus)) {
      defer(rec, allowedFailedStatus)
    }
  }
  const record = await loadLaunchRecordOrRetry(
    port.records,
    fallbackRecord,
    attempt,
    allowedFailedStatus,
    scheduleRetry,
    defer
  )
  if (!record || wslHostLaunchSkip(port, record, allowedFailedStatus)) {
    return
  }
  const pairing = await pairedAsWslHost(port.deps, record)
  if (pairing !== 'paired') {
    if (pairing === 'unreadable') {
      retry(record)
    }
    return
  }
  const identity = await sameDistroIdentity(port.deps, record, attempt > 0)
  if (identity === 'mismatch') {
    return
  }
  if (identity === 'unreadable' || port.connector.isSettling(record.distro)) {
    retry(record)
    return
  }
  // Re-read after awaits: a concurrent opt-out or removal replaces the stored record.
  const latest = await loadLaunchRecordOrRetry(
    port.records,
    record,
    attempt,
    allowedFailedStatus,
    scheduleRetry,
    defer
  )
  if (!latest || wslHostLaunchSkip(port, latest, allowedFailedStatus)) {
    return
  }
  port.publish(latest, CONNECTING)
  const connecting = port.status(environmentId)
  try {
    await port.connector.connect(latest.distro, { noBoot: true, requireInstalled: true })
    if (port.status(environmentId) === connecting) {
      const connection = port.connector.get(latest.distro)
      port.publish(latest, connection ? READY : CLOSED, connection)
    }
  } catch (error) {
    let resetToClosed = false
    if (port.status(environmentId) === connecting) {
      port.publish(latest, CLOSED)
      resetToClosed = true
      if (isNoBootRefusal(error)) {
        defer(latest)
        return
      }
    }
    const current = port.status(environmentId)
    const allowDeferredUpdate = isRetryableDeferredLaunchError(error)
    if (
      !isNoBootRefusal(error) &&
      !isPermanentLaunchError(error) &&
      (current?.state === 'failed' || current?.state === 'closed') &&
      (!current.deferredUpdate || allowDeferredUpdate)
    ) {
      scheduleRetry(latest, attempt, current, resetToClosed, allowDeferredUpdate)
    }
  }
}
