/**
 * #49559: at launch, connect each WSL host the user left on (the default) whose distro already
 * runs. One running-list read decides; a stopped or unconfirmed distro is never booted (E9,
 * #20184/#27684). Its host connects the next time any read confirms the distro running. A connect
 * that failed is tried again with a backoff while the distro runs (#78581).
 * Every attempt is a plain no-boot connect with no intent, so it never forces an update, never
 * passes a refused build and never withdraws a Remove.
 */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import {
  deferUntilWslDistroRunning,
  readConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { readWslDistroRegistryIdShared } from '../discovery/wsl-distro-registry-id'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { sameWslDistro } from './wsl-host-add-admission'
import { isWslHostIdleStopped } from './wsl-host-idle-stop'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { isNoBootRefusal, WslOrcadNotInstalledError } from '../orcad/wsl-orcad-connection-errors'
import { isFinalWslOrcadFailure } from '../orcad/wsl-orcad-liveness-recovery'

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
// A status that says nothing is connected or connecting, so the launch may still try.
const RESTING_STATES = new Set<WslHostStatus['state']>([
  'distro-stopped',
  'idle',
  'closed',
  'failed'
])
/** #78581: waits between tries after a failed launch connect; the last one repeats. */
const RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000]
// One launch per service: a second call (a re-registered window) attempts nothing.
const launched = new WeakSet<WslHostConnector>()

/** Why the launch leaves this host alone; null when it may try. Spawns nothing. */
export function wslHostLaunchSkip(
  port: Pick<WslHostLaunchPort, 'deps' | 'connector' | 'mayWake' | 'status'>,
  record: WslHostDeploymentRecord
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
  // An update this run deferred waits on the user's Update or Force. In memory only: at launch the
  // connect itself re-decides (downgrades refused, live terminals defer).
  if (status?.deferredUpdate) {
    return 'update-pending'
  }
  // Something else (a focus, the user's Connect, liveness) already connected or decided it.
  if ((status && !RESTING_STATES.has(status.state)) || port.connector.get(record.distro)) {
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
  const deferral = launchDeferrals(port)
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

type LaunchDeferral = {
  /** Tries again once a read confirms the distro running. */
  untilRunning: (record: WslHostDeploymentRecord) => void
  /** Tries again after a backoff: the distro runs, but the connect failed. */
  retryLater: (record: WslHostDeploymentRecord) => void
}

/** Waits for a running read or a backoff; cancelled once the host reaches Ready any other way, or is removed. */
function launchDeferrals(port: WslHostLaunchPort): LaunchDeferral {
  const cancels = new Map<string, () => void>()
  const failures = new Map<string, number>()
  let unsubscribe: (() => void) | null = null
  const settle = (environmentId: string): void => {
    cancels.get(environmentId)?.()
    cancels.delete(environmentId)
    if (cancels.size === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  }
  const hold = (
    environmentId: string,
    wait: (run: () => Promise<void>) => (() => void) | void
  ): void => {
    unsubscribe ??= port.onStatusesChanged(() => {
      // Deleting the visited entry mid-iteration is safe for a Map.
      for (const id of cancels.keys()) {
        if (port.status(id)?.state === 'ready') {
          settle(id)
        }
      }
      // Removed: its record is gone. No status alone isn't removal; an unreadable launch publishes none.
      if ([...cancels.keys()].some((id) => !port.status(id))) {
        void port
          .records()
          .then((records) => {
            for (const id of cancels.keys()) {
              if (!records.some((record) => record.environmentId === id)) {
                settle(id)
              }
            }
          })
          .catch(() => {})
      }
    })
    cancels.get(environmentId)?.()
    const cancel = wait(() => {
      settle(environmentId)
      return attemptWslHostLaunchConnect(port, environmentId, deferral)
    })
    cancels.set(environmentId, cancel ?? (() => {}))
  }
  const deferral: LaunchDeferral = {
    untilRunning: ({ distro, environmentId }) => {
      const deferUntilRunning = port.deps.deferUntilRunning ?? deferUntilWslDistroRunning
      hold(environmentId, (run) =>
        deferUntilRunning(distro, `wsl-host-launch:${environmentId}`, run)
      )
    },
    retryLater: ({ environmentId }) => {
      const failed = failures.get(environmentId) ?? 0
      failures.set(environmentId, failed + 1)
      hold(environmentId, (run) => {
        const delay = RETRY_DELAYS_MS[Math.min(failed, RETRY_DELAYS_MS.length - 1)]
        const timer = setTimeout(() => void run().catch(() => {}), delay)
        timer.unref?.()
        return () => clearTimeout(timer)
      })
    }
  }
  return deferral
}

/** One no-boot connect that never installs a server; tries again unless the outcome is final. */
async function attemptWslHostLaunchConnect(
  port: WslHostLaunchPort,
  environmentId: string,
  deferral: LaunchDeferral
): Promise<void> {
  const record = (await port.records()).find((entry) => entry.environmentId === environmentId)
  if (!record) {
    return
  }
  const blocked =
    launchAttemptBlock(port, record) ??
    ((await pairedAsWslHost(port, record)) ? null : 'final') ??
    (await distroIdentityBlock(port, record)) ??
    // Re-checked after those awaits: a focus or the user's Connect may have connected it.
    launchAttemptBlock(port, record)
  if (blocked) {
    if (blocked === 'later') {
      deferral.retryLater(record)
    }
    return
  }
  port.publish(record, CONNECTING)
  const connecting = port.status(environmentId)
  try {
    await port.connector.connect(record.distro, { noBoot: true, requireInstalled: true })
    // A joined connect may have published Ready before this spinner: never leave it spinning.
    if (port.status(environmentId) === connecting) {
      const connection = port.connector.get(record.distro)
      port.publish(record, connection ? READY : CLOSED, connection)
    }
  } catch (error) {
    // A real failure publishes Failed itself (Connect stays offered); a quiet one published
    // nothing, so take back the spinner.
    if (port.status(environmentId) === connecting) {
      port.publish(record, CLOSED)
    }
    if (port.status(environmentId)?.state === 'ready') {
      return
    }
    if (isNoBootRefusal(error)) {
      deferral.untilRunning(record)
    } else if (!(error instanceof WslOrcadNotInstalledError) && !isFinalWslOrcadFailure(error)) {
      deferral.retryLater(record)
    }
  }
}

/** `later`: something may still clear it. `final`: only the user can. */
type LaunchAttemptBlock = 'later' | 'final'

function launchAttemptBlock(
  port: WslHostLaunchPort,
  record: WslHostDeploymentRecord
): LaunchAttemptBlock | null {
  const skip = wslHostLaunchSkip(port, record)
  if (skip === 'already-handled') {
    // Another path is still connecting it, and may fail.
    return port.status(record.environmentId)?.state === 'ready' ? 'final' : 'later'
  }
  return skip ? 'final' : port.connector.isSettling(record.distro) ? 'later' : null
}

/** The pairing still names this host as a WSL host: a key or SSH conflict hides the link. */
async function pairedAsWslHost(
  port: WslHostLaunchPort,
  record: WslHostDeploymentRecord
): Promise<boolean> {
  try {
    const environment = await resolveEnvironment(port.deps.userDataPath(), record.environmentId)
    return (
      isWslHostRuntimeEnvironment(environment) &&
      sameWslDistro(environment.orcadDeployment.distro, record.distro)
    )
  } catch {
    return false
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
