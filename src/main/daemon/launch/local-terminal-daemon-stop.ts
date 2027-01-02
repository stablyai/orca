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
import {
  isMacPrimaryStandbySlot,
  type MacPrimaryStandbySlot
} from '../executable-host/macos/macos-daemon-job-label'
import { readMacDaemonStartupJobState } from '../executable-host/macos/macos-daemon-job-state'
import {
  bootOutMacDaemonJobs,
  listMacDaemonJobsForUninstall,
  type MacDaemonJobListing
} from '../executable-host/macos/macos-retired-daemon-jobs'
import { discoverRetiredMacDaemon } from '../executable-host/macos/macos-retired-primary'
import { recoverRetiredMacDaemonJob } from '../executable-host/macos/macos-retired-daemon-recovery'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { listLiveDaemonProtocols } from './daemon-generation-liveness'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

const KNOWN_PROTOCOLS: readonly number[] = [PROTOCOL_VERSION, ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS]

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

async function runningMacJobs(userDataPath: string) {
  const running: MacDaemonJobListing[] = []
  for (const job of await listMacDaemonJobsForUninstall(userDataPath)) {
    if (job.pid === null) {
      const state = await readMacDaemonStartupJobState(job.service)
      if (state === 'missing' || state === 'stopped') {
        continue
      }
      throw new UnverifiedTerminalDaemonError('Could not verify macOS terminal service state.')
    }
    running.push(job)
  }
  return running
}

export async function isLocalTerminalDaemonLive(userDataPath: string): Promise<boolean> {
  try {
    return (
      (await liveDaemonProtocols(userDataPath)).length > 0 ||
      (process.platform === 'darwin' && (await runningMacJobs(userDataPath)).length > 0)
    )
  } catch {
    // An inconclusive probe must return uninstall to the preview for manual review.
    return true
  }
}

export class UnverifiedTerminalDaemonError extends Error {}

type RetiredSlot = 'primary' | MacPrimaryStandbySlot | 'relay' | 'relay-ho'

const isRetiredSlot = (slot: unknown): slot is RetiredSlot =>
  slot === 'primary' || slot === 'relay' || slot === 'relay-ho' || isMacPrimaryStandbySlot(slot)

type DaemonTarget = [
  relay: boolean,
  protocol: number,
  pid: number,
  startedAtMs: number,
  launchNonce: string,
  processStart?: string,
  retiredSlot?: RetiredSlot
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
  if (Array.isArray(value) && value.length >= 5 && value.length <= 7) {
    const [relay, protocol, pid, startedAtMs, launchNonce, processStart, slot]: unknown[] = value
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
      if (slot === undefined) {
        return target
      }
      if (
        processStart === String(startedAtMs) &&
        KNOWN_PROTOCOLS.includes(protocol) &&
        isRetiredSlot(slot) &&
        relay === slot.startsWith('relay')
      ) {
        target[6] = slot
        return target
      }
    }
  }
  throw new UnverifiedTerminalDaemonError('Missing terminal daemon identity.')
}

/** Pin confirmation to the observed generations, including replacements on the same socket. */
export async function listLocalTerminalDaemonTargets(userDataPath: string): Promise<string[]> {
  const live = await liveDaemonProtocols(userDataPath)
  const targets = await Promise.all(
    live.map(async ({ dir, protocol, relay }) => {
      const owner = await authenticateDaemonEndpoint({
        socketPath: getDaemonSocketPath(dir, protocol),
        tokenPath: getDaemonTokenPath(dir, protocol),
        protocolVersion: protocol
      }).catch(() => null)
      if (!owner) {
        throw new UnverifiedTerminalDaemonError('Could not verify the terminal daemon identity.')
      }
      return requireDaemonTarget([
        relay,
        protocol,
        owner.pid,
        owner.startedAtMs,
        owner.launchNonce,
        await processStartKey(owner.pid)
      ])
    })
  )
  if (process.platform === 'darwin') {
    const [primary, relayDir] = profileRuntimeDirs(userDataPath)
    for (const job of await runningMacJobs(userDataPath)) {
      const relay = job.suffix?.startsWith('relay') ?? false
      if (
        targets.some(
          ([r, version, pid]) => r === relay && version === job.protocol && pid === job.pid
        )
      ) {
        continue
      }
      const dir = relay ? relayDir : primary
      const owner =
        KNOWN_PROTOCOLS.includes(job.protocol) && !job.suffix?.startsWith('rust')
          ? await discoverRetiredMacDaemon(userDataPath, dir, job.suffix, job.protocol)
          : null
      if (!owner || owner.pid !== job.pid) {
        throw new UnverifiedTerminalDaemonError(
          'Could not verify a retired macOS terminal service.'
        )
      }
      targets.push(
        requireDaemonTarget([
          relay,
          job.protocol,
          owner.pid,
          owner.startedAtMs,
          owner.launchNonce,
          String(owner.startedAtMs),
          job.suffix ?? 'primary'
        ])
      )
    }
  }
  return targets.map((target) => JSON.stringify(target))
}

function parseDaemonTarget(target: string): DaemonTarget {
  return requireDaemonTarget(JSON.parse(target))
}

// Only exit tracking may follow an endpoint into a retired macOS job.
export function isTerminalDaemonTargetListed(
  target: string,
  listed: readonly string[],
  purpose: 'approval' | 'exit' = 'exit'
): boolean {
  if (listed.includes(target)) {
    return true
  }
  const [relay, protocol, pid, startedAtMs, nonce, start, retiredSlot] = parseDaemonTarget(target)
  return listed.some((entry) => {
    const [otherRelay, version, otherPid, otherStartedAtMs, otherNonce, otherStart, slot] =
      parseDaemonTarget(entry)
    return (
      relay === otherRelay &&
      protocol === version &&
      pid === otherPid &&
      nonce === otherNonce &&
      (slot ? purpose === 'exit' : !retiredSlot && startedAtMs === otherStartedAtMs) &&
      (!start || !otherStart || start === otherStart)
    )
  })
}

export function areTerminalDaemonTargetsApproved(
  targets: readonly string[],
  approved: readonly string[]
): boolean {
  return targets.every((target) => isTerminalDaemonTargetListed(target, approved, 'approval'))
}

type PrimaryShutdown = (protocol: number, identity: DaemonEndpointIdentity) => void

/** Finish may carry a still-listed target into a new preview, but cannot forget a draining process. */
export async function reconcileTerminalDaemonExits(
  approvedTargets: readonly string[],
  nextTargets: readonly string[],
  onPrimaryShutdown: PrimaryShutdown
): Promise<void> {
  for (const target of approvedTargets) {
    if (isTerminalDaemonTargetListed(target, nextTargets)) {
      continue
    }
    const [relay, protocol, pid, startedAtMs, launchNonce, start] = parseDaemonTarget(target)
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
  if (!areTerminalDaemonTargetsApproved(live, approvedTargets)) {
    throw new Error('A different terminal daemon started. Review the uninstall plan again.')
  }
  // A timed-out daemon can unlink both files while it is still disposing its PTYs.
  const [primary, relayDir] = profileRuntimeDirs(userDataPath)
  for (const target of approvedTargets) {
    const [relay, protocol, pid, startedAtMs, launchNonce, start, slot] = parseDaemonTarget(target)
    const dir = relay ? relayDir : primary
    const identity = { pid, startedAtMs, launchNonce }
    const listed = isTerminalDaemonTargetListed(target, live, 'approval')
    if (slot) {
      if (process.platform === 'darwin' && listed) {
        pendingExits?.add(target)
        await recoverRetiredMacDaemonJob(
          userDataPath,
          dir,
          protocol,
          slot === 'primary' ? undefined : slot,
          { owner: identity, isCanceled: () => false, exactStart: true }
        )
      }
      if (!(await approvedProcessExited(pid, start))) {
        throw new Error('Could not confirm that the retired macOS terminal service stopped.')
      }
      pendingExits?.delete(target)
      continue
    }
    if (listed || !(await approvedProcessExited(pid, start))) {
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
