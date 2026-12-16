import {
  inspectProcessLiveness,
  queryWindowsProcess,
  readMacosProcessStartedAtMs
} from '../endpoint/identity/daemon-process-inspection'
import { readDaemonProcessIncarnation } from '../endpoint/identity/daemon-ready-identity'
import { authenticateDaemonEndpoint } from '../transport/client/daemon-endpoint-authentication'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { daemonRuntimeDirFor, relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { macDaemonJobLabel } from '../executable-host/macos/macos-daemon-job-label'
import { releaseMacDaemonJob } from '../executable-host/macos/macos-daemon-job-state'
import {
  listMacDaemonJobVersions,
  listMacHandoverDaemonJobLabels,
  listMacRelayDaemonJobLabels,
  listMacRustDaemonJobLabels
} from '../executable-host/macos/macos-retired-daemon-jobs'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { listLiveDaemonProtocols } from './daemon-generation-liveness'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

const KNOWN_PROTOCOLS: readonly number[] = [PROTOCOL_VERSION, ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
const MAC_JOB_EXIT_WAIT_MS = 5_000

function profileRuntimeDirs(userDataPath: string): [string, string] {
  const runtimeDir = daemonRuntimeDirFor(userDataPath)
  return [runtimeDir, relayRuntimeDirFor(runtimeDir)]
}

async function liveDaemonProtocols(userDataPath: string) {
  const live: { dir: string; protocol: number; relay: boolean }[] = []
  const [primary, relay] = profileRuntimeDirs(userDataPath)
  for (const dir of [primary, relay]) {
    const protocols = await listLiveDaemonProtocols(dir, KNOWN_PROTOCOLS)
    if (protocols === null) {
      throw new Error('Could not verify which terminal daemons are running.')
    }
    for (const protocol of protocols) {
      live.push({ dir, protocol, relay: dir === relay })
    }
  }
  return live
}

export async function isLocalTerminalDaemonLive(userDataPath: string): Promise<boolean> {
  return (await liveDaemonProtocols(userDataPath)).length > 0
}

export class UnverifiedTerminalDaemonError extends Error {}

type DaemonTarget = [
  relay: boolean,
  protocol: number,
  pid: number,
  startedAtMs: number,
  launchNonce: string,
  processStart?: string
]

async function processStartKey(pid: number): Promise<string | undefined> {
  if (process.platform === 'linux') {
    const incarnation = await readDaemonProcessIncarnation(pid)
    return incarnation ? `${incarnation.bootId}:${incarnation.linuxStartTicks}` : undefined
  }
  if (process.platform === 'win32') {
    const processInfo = await queryWindowsProcess(pid)
    return processInfo.status === 'present' ? processInfo.startedAtMs?.toString() : undefined
  }
  return process.platform === 'darwin'
    ? (await readMacosProcessStartedAtMs(pid))?.toString()
    : undefined
}

async function approvedProcessExited(pid: number, expectedStart?: string): Promise<boolean> {
  if (inspectProcessLiveness(pid).status === 'exited') {
    return true
  }
  const current = expectedStart && (await processStartKey(pid))
  return !!current && current !== expectedStart
}

function requireDaemonTarget(value: unknown): DaemonTarget {
  if (Array.isArray(value) && (value.length === 5 || value.length === 6)) {
    const [relay, protocol, pid, startedAtMs, launchNonce, processStart]: unknown[] = value
    if (
      typeof relay === 'boolean' &&
      typeof protocol === 'number' &&
      Number.isSafeInteger(protocol) &&
      protocol > 0 &&
      typeof pid === 'number' &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof startedAtMs === 'number' &&
      Number.isFinite(startedAtMs) &&
      typeof launchNonce === 'string' &&
      launchNonce.length > 0 &&
      (processStart === undefined || (typeof processStart === 'string' && processStart.length > 0))
    ) {
      const target: DaemonTarget = [relay, protocol, pid, startedAtMs, launchNonce]
      if (processStart) {
        target.push(processStart)
      }
      return target
    }
  }
  throw new UnverifiedTerminalDaemonError('Missing terminal daemon identity.')
}

/** Pin confirmation to the observed generations, including replacements on the same socket. */
export async function listLocalTerminalDaemonTargets(userDataPath: string): Promise<string[]> {
  const live = await liveDaemonProtocols(userDataPath)
  return Promise.all(
    live.map(async ({ dir, protocol, relay }) => {
      const owner = await authenticateDaemonEndpoint({
        socketPath: getDaemonSocketPath(dir, protocol),
        tokenPath: getDaemonTokenPath(dir, protocol),
        protocolVersion: protocol
      }).catch(() => null)
      if (!owner) {
        throw new UnverifiedTerminalDaemonError('Could not verify the terminal daemon identity.')
      }
      return JSON.stringify(
        requireDaemonTarget([
          relay,
          protocol,
          owner.pid,
          owner.startedAtMs,
          owner.launchNonce,
          await processStartKey(owner.pid)
        ])
      )
    })
  )
}

// The job is already stopped once its daemon exits (KeepAlive is off); boot it out so no label is left.
async function bootOutMacDaemonJobs(userDataPath: string): Promise<void> {
  const uid = process.getuid?.()
  const versions = await listMacDaemonJobVersions(userDataPath).catch(() => [])
  for (const version of versions) {
    const service = `gui/${uid}/${macDaemonJobLabel(userDataPath, version)}`
    await releaseMacDaemonJob(service, Date.now() + MAC_JOB_EXIT_WAIT_MS).catch(() => false)
  }
  const [handoverLabels, rustLabels, relayLabels] = await Promise.all([
    listMacHandoverDaemonJobLabels(userDataPath).catch(() => []),
    listMacRustDaemonJobLabels(userDataPath).catch(() => []),
    listMacRelayDaemonJobLabels(userDataPath).catch(() => [])
  ])
  for (const label of [...handoverLabels, ...rustLabels, ...relayLabels]) {
    await releaseMacDaemonJob(`gui/${uid}/${label}`, Date.now() + MAC_JOB_EXIT_WAIT_MS).catch(
      () => false
    )
  }
}

type PrimaryShutdown = (protocol: number, identity: DaemonEndpointIdentity) => void

/** Finish may carry a still-listed target into a new preview, but cannot forget a draining process. */
export async function reconcileTerminalDaemonExits(
  approvedTargets: readonly string[],
  nextTargets: readonly string[],
  onPrimaryShutdown: PrimaryShutdown
): Promise<void> {
  for (const target of approvedTargets) {
    if (nextTargets.includes(target)) {
      continue
    }
    const [relay, protocol, pid, startedAtMs, launchNonce, start] = requireDaemonTarget(
      JSON.parse(target)
    )
    if (!(await approvedProcessExited(pid, start))) {
      throw new Error('Could not confirm that the terminal background process stopped.')
    }
    if (!relay) {
      onPrimaryShutdown(protocol, { pid, startedAtMs, launchNonce })
    }
  }
}

export async function stopLocalTerminalDaemons(
  userDataPath: string,
  approvedTargets: readonly string[],
  onPrimaryShutdown?: PrimaryShutdown,
  pendingExits?: Set<string>
): Promise<void> {
  const live = await listLocalTerminalDaemonTargets(userDataPath)
  if (live.some((target) => !approvedTargets.includes(target))) {
    throw new Error('A different terminal daemon started. Review the uninstall plan again.')
  }
  // A timed-out daemon can unlink both files while it is still disposing its PTYs.
  const [primary, relayDir] = profileRuntimeDirs(userDataPath)
  for (const target of approvedTargets) {
    const [relay, protocol, pid, startedAtMs, launchNonce, start] = requireDaemonTarget(
      JSON.parse(target)
    )
    const dir = relay ? relayDir : primary
    const identity = { pid, startedAtMs, launchNonce }
    if (live.includes(target) || !(await approvedProcessExited(pid, start))) {
      const { cleaned } = await cleanupDaemonForProtocol(dir, protocol, identity, {
        waitForProcessExit: true,
        onShutdownRequested: () => pendingExits?.add(target)
      })
      if (!cleaned && !(await approvedProcessExited(pid, start))) {
        pendingExits?.add(target)
        throw new Error('Could not confirm that the terminal background process stopped.')
      }
    }
    pendingExits?.delete(target)
    if (!relay) {
      onPrimaryShutdown?.(protocol, identity)
    }
  }
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath)
  }
  if (await isLocalTerminalDaemonLive(userDataPath)) {
    throw new Error('The terminal background process is still running.')
  }
}
