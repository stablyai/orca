/** Runtime calls: a poll or fetch reaches a WSL host only without booting its distro. */
import { assertWslHostRunAllowed, wslHostRuntimeCallGuard } from '../wsl-host-gate'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import { deferUntilWslDistroRunning } from '../../discovery/wsl-background-distro-gate'
import { noteWslHostFailure } from '../wsl-host-failure-note'
import {
  notConnectedYetFailure,
  rethrowRetryable,
  retryableConnectFailure,
  settlingConnectFailure
} from './wsl-host-connect-failure'
import {
  WslDistroConfirmedStoppedError,
  WslDistroNotRunningError
} from '../../orcad/connection/wsl-orcad-connection-errors'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { wslHostSwitchedOffRefusal } from '../add-and-remove/wsl-host-add-admission'
import {
  wslHostConnectByHandMessage,
  wslHostStoppedMessage
} from '#shared/remote-runtime/wsl-hosts/wsl-host-stopped-message'
import { admitConnectToPendingHost } from '../add-and-remove/wsl-host-removal'
import {
  takeWslHostSwitchOffStateRead,
  wslHostFirstConnectRefused
} from '../wsl-host-switch-off-gate'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import {
  idleStopEndedTerminals,
  isWslHostIdleStopped,
  pendingWslHostWake,
  wakeWslHostAfterIdleStop
} from '../wsl-host-idle-stop'
import { recheckStoppedWslDistros, wasRunningReadCached } from './wsl-stopped-distro-recheck'
import { RUNTIME_IDLE_STOPPED_MESSAGE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'

export type WslHostRuntimeCallPort = {
  record: WslHostDeploymentRecord | null
  connector: WslHostConnector | null
  deps: WslHostServiceDependencies
  removing: ReadonlySet<string>
  /** Hosts a confirmed stop parked: no runtime call reconnects them until the distro runs again. */
  parked: Set<string>
  isVisible: () => boolean
  /** Bumped when Ready arrives, so an older probe cannot overtake its pending registry read. */
  readyGeneration: () => number
  retireConnectionChange: (distro: string) => void
  /** Shown as liveness shows a stop, so the host's panes offer Start. */
  publishStopped: (record: WslHostDeploymentRecord) => void
  publishReady: (record: WslHostDeploymentRecord, connection: WslOrcadConnection) => void
  /** The same call again, once the distro is confirmed running. */
  retry: () => Promise<void>
  /** Reconnects a host with nothing open here for an explicit act; false when it may not. */
  reconnectRequested?: () => Promise<boolean>
  /** The user asked for this call (a gesture, a focus, Start): only it wakes an idle-stopped host. */
  wake?: boolean
  /** A poll: refused while idle-stopped, never waiting on a wake. */
  background?: boolean
  /** An explicit act, never an inferred gesture: only it reconnects a host with nothing open. */
  personAsked?: boolean
}

/**
 * It reconnects only to a distro confirmed running, for visible work or the user's own call; a
 * confirmed stop parks the host until the distro runs again (started by the user or elsewhere),
 * never booting it.
 */
export async function ensureWslHostForRuntimeCall(
  environmentId: string,
  port: WslHostRuntimeCallPort
): Promise<void> {
  const { record, connector, deps, parked } = port
  if (!record || !connector) {
    return
  }
  // Before the connected-host early return: with the bridge offline, off means no host serves.
  const switchedOff = wslHostSwitchedOffRefusal(deps)
  if (switchedOff) {
    throw noteWslHostFailure(new Error(switchedOff.message), 'switched_off')
  }
  if (isWslHostIdleStopped(environmentId)) {
    return wakeIdleStoppedHost(record, port)
  }
  const generation = port.readyGeneration()
  // Switch off: no runtime call makes a host's first connect this session; Connect or Start does.
  if (wslHostFirstConnectRefused(deps, generation)) {
    return refuseFirstConnect(record, port)
  }
  const readAt = performance.now()
  let reachability = await connector.reachability(record.distro, environmentId)
  // A user's call: a list cached since a stop cannot see a start from a Windows shell, and a failed
  // one says nothing.
  const recheck = deps.recheckStoppedDistros ?? recheckStoppedWslDistros
  const outdated =
    reachability === 'unavailable' || (reachability === 'stopped' && wasRunningReadCached(readAt))
  if (port.wake && (await recheck(outdated))) {
    reachability = await connector.reachability(record.distro, environmentId)
  }
  if (reachability === 'available') {
    return
  }
  assertWslHostRunAllowed(deps, port.removing, environmentId)
  // A pending host never reconnects for a runtime call.
  await admitConnectToPendingHost(deps.userDataPath(), record, false)
  // A Start or New Terminal connected during preparation: its 'stopped' would mark live terminals exited.
  if (port.readyGeneration() !== generation) {
    return ensureWslHostForRuntimeCall(environmentId, port)
  }
  if (reachability === 'stopped') {
    parkStopped(record, port)
  }
  if (parked.has(environmentId)) {
    throw wslHostRuntimeCallGuard(wslHostStoppedMessage(record.distro), 'parked')
  }
  const nothingOpen = !port.isVisible()
  if (
    reachability === 'unreachable' &&
    nothingOpen &&
    port.personAsked &&
    !port.background &&
    (await port.reconnectRequested?.())
  ) {
    return
  }
  // Unconfirmed (running list unreadable, or possibly stale right after an exit) or not
  // visible: refuse rather than risk a boot; liveness publishes the verdict.
  if (reachability !== 'unreachable' || nothingOpen) {
    throw notConnectedYetFailure(record.distro)
  }
  if (connector.isSettling(record.distro)) {
    throw settlingConnectFailure(record.distro)
  }
  await connector
    .connect(record.distro, { noBoot: true, ...(port.wake ? {} : { background: true }) })
    .catch((error: unknown) => refuseAfterNoBootConnect(error, record, port, generation))
}

/**
 * The connect's own running re-check refused: the call gets the verdict a read before it would
 * have given, so a stop parks the host and its panes offer Start, never the gate's internal words.
 */
async function refuseAfterNoBootConnect(
  error: unknown,
  record: WslHostDeploymentRecord,
  port: WslHostRuntimeCallPort,
  generation: number
): Promise<void> {
  if (!(error instanceof WslDistroNotRunningError)) {
    throw retryableConnectFailure(record.distro, error)
  }
  // A proven stop parks at once: a re-read could join a stale probe and read 'unreachable'.
  const reachability =
    error instanceof WslDistroConfirmedStoppedError
      ? 'stopped'
      : await port.connector?.reachability(record.distro, record.environmentId)
  // A Start meanwhile owns the host: its 'stopped' would mark live terminals exited.
  if (port.readyGeneration() !== generation) {
    return ensureWslHostForRuntimeCall(record.environmentId, port)
  }
  if (reachability === 'available') {
    return
  }
  if (reachability === 'stopped') {
    parkStopped(record, port)
    throw wslHostRuntimeCallGuard(wslHostStoppedMessage(record.distro), 'parked')
  }
  // A stop note that proved no stop: retryable, so the pane recovers once liveness re-readies it.
  // Each retry is another no-boot call.
  throw settlingConnectFailure(record.distro)
}

/** Refused before any read, except a host's first refusal this session: that one reads whether
 *  the distro is stopped, so its panes offer Start instead of only "Connect it". */
async function refuseFirstConnect(
  record: WslHostDeploymentRecord,
  port: WslHostRuntimeCallPort
): Promise<never> {
  const { environmentId, distro } = record
  if (
    !port.parked.has(environmentId) &&
    takeWslHostSwitchOffStateRead(environmentId) &&
    (await port.connector?.reachability(distro, environmentId)) === 'stopped'
  ) {
    parkStopped(record, port)
  }
  throw port.parked.has(environmentId)
    ? wslHostRuntimeCallGuard(wslHostStoppedMessage(distro), 'parked')
    : wslHostRuntimeCallGuard(wslHostConnectByHandMessage(distro), 'unavailable')
}

function idleStopRefusal(environmentId: string): Error {
  return wslHostRuntimeCallGuard(RUNTIME_IDLE_STOPPED_MESSAGE, 'idle', {
    terminalsGone: idleStopEndedTerminals(environmentId)
  })
}

/** Orca stopped this host idle (#46567): only a user's call wakes it, booting the distro if needed. */
async function wakeIdleStoppedHost(
  record: WslHostDeploymentRecord,
  port: WslHostRuntimeCallPort
): Promise<void> {
  const { environmentId, distro } = record
  if (!port.wake) {
    const pending = port.background ? null : pendingWslHostWake(environmentId)
    if (!pending) {
      throw idleStopRefusal(environmentId)
    }
    // The wake's own caller hears why it failed; one that only joined waits for the next wake.
    return pending.catch((error: unknown) => {
      throw isWslHostIdleStopped(environmentId) ? idleStopRefusal(environmentId) : error
    })
  }
  assertWslHostRunAllowed(port.deps, port.removing, environmentId)
  await admitConnectToPendingHost(port.deps.userDataPath(), record, false)
  port.parked.delete(environmentId)
  await wakeWslHostAfterIdleStop(environmentId, async () => {
    await port.connector?.connect(distro).catch(rethrowRetryable(distro))
  })
}

// verify-7: a keystroke met the stop before liveness did; parked silently, the pane died unexplained.
function parkStopped(record: WslHostDeploymentRecord, port: WslHostRuntimeCallPort): void {
  const { environmentId, distro } = record
  port.retireConnectionChange(distro)
  // A stop liveness may never hear (an adopted holder): the distro that runs next may launch again.
  port.connector?.forgetLaunchRefusal?.(distro)
  if (!port.parked.has(environmentId)) {
    port.parked.add(environmentId)
    port.publishStopped(record)
  }
  const deferUntilRunning = port.deps.deferUntilRunning ?? deferUntilWslDistroRunning
  deferUntilRunning(distro, `wsl-host-parked:${environmentId}`, () => {
    if (port.parked.delete(environmentId)) {
      void resumeAfterStop(record, port).catch(() => {})
    }
  })
}

async function resumeAfterStop(
  record: WslHostDeploymentRecord,
  port: WslHostRuntimeCallPort
): Promise<void> {
  // A stop published after liveness had already reconnected would leave Start on a working host.
  const connection = port.connector?.get(record.distro) ?? null
  if (
    connection &&
    (await port.connector?.reachability(record.distro, record.environmentId)) === 'available'
  ) {
    port.publishReady(record, connection)
    return
  }
  if (port.isVisible()) {
    await port.retry()
  }
}
