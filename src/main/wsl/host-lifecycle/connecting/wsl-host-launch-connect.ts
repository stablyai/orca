/**
 * #49559: at launch, connect each WSL host the user left on (the default) whose distro already
 * runs. One running-list read decides; a stopped or unconfirmed distro is never booted
 * (#20184/#27684). Its host connects the next time any read confirms the distro running. A connect
 * that failed is tried again with a backoff while the distro runs (#78581).
 * Every attempt is a plain no-boot connect with no intent, so it never forces an update, never
 * passes a refused build and never withdraws a Remove.
 */
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../../orcad/connection/wsl-orcad-connection-status'
import { readConfirmedRunningWslDistros } from '../../discovery/wsl-background-distro-gate'
import { readWslDistroRegistryIdShared } from '../../discovery/wsl-distro-registry-id'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { launchDeferrals, type LaunchDeferral } from './wsl-host-launch-retry'
import { sameWslDistro } from '../add-and-remove/wsl-host-add-admission'
import { isWslHostIdleStopped } from '../wsl-host-idle-stop'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import {
  orcadLaunchBlockClearsItself,
  orcadLaunchBlockedCause
} from '../../../managed-server/activation/orcad-launch-blocked'
import { isWaitingOrcadUpdateDeferral } from '../../../managed-server/lifecycle/updates/orcad-managed-auto-update'
import {
  isNoBootRefusal,
  WslOrcadNotInstalledError
} from '../../orcad/connection/wsl-orcad-connection-errors'
import { isFinalWslOrcadFailure } from '../../orcad/liveness/wsl-orcad-liveness-recovery'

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
  connectFailed: (record: WslHostDeploymentRecord, error: unknown) => void
}

type WslHostLaunchSkip =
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
// A status that says nothing is connected or connecting, so the launch may still try.
const RESTING_STATES = new Set<WslHostStatus['state']>(['distro-stopped', 'idle', 'closed'])
// One launch per service: a second call (a re-registered window) attempts nothing.
const launched = new WeakSet<WslHostConnector>()

/** The user, or Orca until the user acts, left this host off: no connect nobody asked for. */
export function wslHostLeftOff(
  record: WslHostDeploymentRecord,
  status: WslHostStatus | undefined,
  /** The caller's own connect failed, so a Failed status is its own. */
  retry = false
): 'opted-out' | 'idle-stopped' | 'update-pending' | null {
  if (record.connectOnLaunch === false) {
    return 'opted-out'
  }
  // Orca stopped it idle: only the user wakes it (#46567). A deferral never outlives a Ready, so
  // a host held after one is never re-dialed from here.
  if (isWslHostIdleStopped(record.environmentId)) {
    return 'idle-stopped'
  }
  // An update this run deferred waits on the user's Update or Force. In memory only: at launch the
  // connect itself re-decides (downgrades refused, live terminals defer).
  // Failed on a temporary deferral means the running server didn't answer: a retry may adopt it.
  const unanswered =
    retry &&
    status?.state === 'failed' &&
    isWaitingOrcadUpdateDeferral(status.deferredUpdate?.code ?? '')
  return status?.deferredUpdate && !unanswered ? 'update-pending' : null
}

/** Why the launch leaves this host alone; null when it may try. Spawns nothing. */
function wslHostLaunchSkip(
  port: Pick<WslHostLaunchPort, 'deps' | 'connector' | 'mayWake' | 'status'>,
  record: WslHostDeploymentRecord,
  /** The launch's own connect failed, so a Failed status is its own. */
  retry = false
): WslHostLaunchSkip | null {
  // Turned off in Settings → Remote Orca servers: the row disables Connect, so launch connects nothing.
  if (!port.deps.isEnabled() || !port.mayWake(record)) {
    return 'gated'
  }
  const status = port.status(record.environmentId)
  const leftOff = wslHostLeftOff(record, status, retry)
  if (leftOff) {
    return leftOff
  }
  // Something else (a focus, the user's Connect, liveness) already connected or decided it.
  const resting =
    !status || RESTING_STATES.has(status.state) || (retry && status.state === 'failed')
  if (!resting || port.connector.get(record.distro)) {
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
  const candidates = (await port.records()).filter((record) => !wslHostLaunchSkip(port, record))
  if (candidates.length === 0) {
    return
  }
  const read = await (port.deps.readRunningDistros ?? readConfirmedRunningWslDistros)()
  const deferral = launchDeferrals(port, (environmentId, held, retry) =>
    attemptWslHostLaunchConnect(port, environmentId, held, retry)
  )
  for (const record of candidates) {
    const running =
      read.status === 'confirmed' &&
      read.distros.some((distro) => sameWslDistro(distro, record.distro))
    if (running) {
      await attemptWslHostLaunchConnect(port, record.environmentId, deferral)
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
    deferral.untilRunning(record)
  }
}

/** One no-boot connect that never installs a server; tries again unless the outcome is final. */
async function attemptWslHostLaunchConnect(
  port: WslHostLaunchPort,
  environmentId: string,
  deferral: LaunchDeferral,
  retry = false
): Promise<void> {
  const record = (await port.records()).find((entry) => entry.environmentId === environmentId)
  if (!record) {
    return
  }
  const blocked =
    launchAttemptBlock(port, record, retry) ??
    (await pairingBlock(port, record)) ??
    (await distroIdentityBlock(port, record)) ??
    // Re-checked after those awaits: a focus or the user's Connect may have connected it.
    launchAttemptBlock(port, record, retry)
  if (blocked) {
    if (blocked === 'later') {
      deferral.retryLater(record)
    }
    return
  }
  // A retry keeps showing why the last try failed until the connect itself reports.
  if (!retry) {
    port.publish(record, CONNECTING)
  }
  const shown = port.status(environmentId)
  try {
    await port.connector.connect(record.distro, {
      noBoot: true,
      requireInstalled: true,
      ...(retry ? { background: true } : {})
    })
    // A joined connect may have published Ready before this spinner: never leave it spinning.
    if (port.status(environmentId) === shown) {
      const connection = port.connector.get(record.distro)
      port.publish(record, connection ? READY : CLOSED, connection)
    }
  } catch (error) {
    // A real failure publishes Failed itself (Connect stays offered); a quiet one published
    // nothing, so take back the spinner.
    if (!retry && port.status(environmentId) === shown) {
      port.publish(record, CLOSED)
    }
    // Another path connected it, or is trying now.
    const state = port.status(environmentId)?.state
    if (state === 'ready' || state === 'connecting') {
      return
    }
    if (isNoBootRefusal(error)) {
      deferral.untilRunning(record)
      return
    }
    const final = isFinalLaunchFailure(error)
    // A retry may follow a wait that connected nothing: then this is the first failure.
    if (final || (retry && shown?.state === 'failed')) {
      port.connectFailed(record, error)
    }
    if (!final) {
      deferral.retryLater(record)
    }
  }
}

export function isFinalLaunchFailure(error: unknown): boolean {
  const blocked = orcadLaunchBlockedCause(error)
  if (blocked && orcadLaunchBlockClearsItself(blocked.reason)) {
    return false
  }
  return error instanceof WslOrcadNotInstalledError || isFinalWslOrcadFailure(error)
}

/** `later`: something may still clear it. `final`: only the user can. */
type LaunchAttemptBlock = 'later' | 'final'

function launchAttemptBlock(
  port: WslHostLaunchPort,
  record: WslHostDeploymentRecord,
  retry: boolean
): LaunchAttemptBlock | null {
  const skip = wslHostLaunchSkip(port, record, retry)
  if (skip) {
    // An unanswered WSL read settles nothing; liveness may still find the host down.
    const unanswered = port.status(record.environmentId)?.state === 'unverifiable'
    return skip === 'already-handled' && unanswered ? 'later' : 'final'
  }
  return port.connector.isSettling(record.distro) ? 'later' : null
}

/** The pairing still names this host as a WSL host: a key or SSH conflict hides the link. */
async function pairingBlock(
  port: WslHostLaunchPort,
  record: WslHostDeploymentRecord
): Promise<LaunchAttemptBlock | null> {
  try {
    const environment = await resolveEnvironment(port.deps.userDataPath(), record.environmentId)
    return isWslHostRuntimeEnvironment(environment) &&
      sameWslDistro(environment.orcadDeployment.distro, record.distro)
      ? null
      : 'final'
  } catch {
    return 'later'
  }
}

/** A distro unregistered and re-imported under the same name is a new one: never deploy into it here. */
async function distroIdentityBlock(
  port: WslHostLaunchPort,
  record: WslHostDeploymentRecord
): Promise<LaunchAttemptBlock | null> {
  if (!record.distroId) {
    return null
  }
  const read = port.deps.readDistroId ?? ((distro) => readWslDistroRegistryIdShared(distro))
  const distroId = await read(record.distro).catch(() => null)
  return distroId === record.distroId ? null : distroId === null ? 'later' : 'final'
}
