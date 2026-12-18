import { TOPOD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/topod-distribution/topod-profile-preflight'
import { TOPOD_LAUNCH_REUSED_MARKER, TOPOD_LAUNCH_SPAWNED_MARKER } from './topod-remote-pid-marker'
import {
  parseEndpointPort,
  parseLaunchMarkerPid,
  parseTopodRuntimeMetadataEndpoint,
  parseReusedIncumbentPid,
  posixLiveSlotMetadataCommand,
  posixRepairVerifiedSlotPidCommand
} from './topod-runtime-metadata-parse'
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  topodLaunchCommand,
  parseTopodReadinessOutput,
  type TopodLaunchSpec,
  type TopodReadinessParse
} from './topod-remote-launch'
import {
  hasWindowsTopodLaunchReport,
  readWindowsTopodLaunchReport,
  readWindowsTopodSlotRuntime,
  readWindowsTopodSlotEntry,
  windowsTopodLaunchCommand,
  windowsTopodLaunchRuntimeCommand
} from './topod-remote-launch-windows'
import {
  TOPOD_READINESS_WAIT_MAX_SECONDS,
  topodLaunchExitedDuringWait,
  topodReadinessWaitCommand,
  parseTopodReadinessWaitOutput
} from './topod-remote-readiness-wait'
import type { TopodHostTransport } from './topod-host-transport'
import { isRemoteTransportRefusal } from './remote-install-transport'
import { prepareTopodLaunchSshAuth } from './topod-ssh-auth-sock'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import {
  currentTopodFence,
  isTopodFenceLost,
  TopodFenceLostError,
  posixTopodFenceGuard
} from '../activation/topod-activation-fence-scope'
import { topodWindowsHomeOpCommand } from './topod-remote-windows-node'
import { TOPOD_WINDOWS_FENCE_ARG } from '../host-state/topod-windows-host-fence-ops'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

// Pause even after early host answers to avoid a tight retry loop.
const READINESS_RETRY_PAUSE_MS = 1_000

export type TopodRemoteExecTarget = {
  conn: TopodHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  /** Locates the runtime store for host-record scripts; required on Windows, unused elsewhere. */
  remoteHome?: string
}

/** A held activation fence must still name this run before any host step. */
export async function execTopodRemote(
  target: TopodRemoteExecTarget,
  command: string,
  signal = target.signal,
  beforeDispatch?: () => void
): Promise<string> {
  const fence = currentTopodFence()
  const run = (line: string): Promise<string> =>
    execCommand(target.conn, line, {
      wrapCommand: target.host.commandDialect !== 'powershell',
      signal
    })
  try {
    if (!fence) {
      beforeDispatch?.()
      return await run(command)
    }
    if (!isWindowsRemoteHost(target.host)) {
      beforeDispatch?.()
      return await run(`${posixTopodFenceGuard(fence)} ${command}`)
    }
    // Host ops check ownership internally; other commands need a preceding check.
    if (!command.includes(TOPOD_WINDOWS_FENCE_ARG) && target.remoteHome) {
      await run(topodWindowsHomeOpCommand(target.host, target.remoteHome, 'fence-check', []))
    }
    beforeDispatch?.()
    return await run(command)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    throw isTopodFenceLost(error) ? new TopodFenceLostError() : error
  }
}

/** Only confirmed failures use fallback; unconfirmed failures and lost fences propagate. */
export function execTopodRemoteOr(
  target: TopodRemoteExecTarget,
  command: string,
  fallback = ''
): Promise<string> {
  return execTopodRemote(target, command).catch((error: unknown) => {
    if (isUnconfirmedSshCommandTermination(error) || error instanceof TopodFenceLostError) {
      throw error
    }
    return fallback
  })
}

/** Recovery paths must finish even when the request that started them was cancelled. */
export function withoutAbortSignal<T extends { signal?: AbortSignal }>(
  options: T
): Omit<T, 'signal'> {
  const { signal: _signal, ...rest } = options
  return rest
}

async function readinessMatchesReusedIncumbent(
  target: TopodRemoteExecTarget,
  spec: Pick<TopodLaunchSpec, 'userDataDir' | 'remoteInstallDir' | 'nodePath'>,
  reusedPid: number,
  readiness: ServeReadiness
): Promise<boolean> {
  if (isWindowsRemoteHost(target.host)) {
    return true
  }
  if (!readiness.runtimeId) {
    return false
  }
  if (readiness.health?.pid !== undefined && readiness.health.pid !== reusedPid) {
    return false
  }
  const raw = await execTopodRemote(
    target,
    posixLiveSlotMetadataCommand({
      host: target.host,
      userDataDir: spec.userDataDir,
      remoteInstallDir: spec.remoteInstallDir,
      pid: reusedPid,
      legacyNodePath: spec.nodePath
    })
  )
  const meta = parseTopodRuntimeMetadataEndpoint(raw, readiness.runtimeId)
  if (!meta || meta.pid !== reusedPid) {
    return false
  }
  const readyPort = parseEndpointPort(readiness.boundEndpoint)
  return readyPort === null || readyPort === meta.port
}

/**
 * A readiness read that failed this way will fail the same way on every retry, so the wait ends.
 * A refused transport (a WSL no-boot connect whose distro stopped) starts nothing more; retrying
 * it until the startup deadline only holds up the user connect queued behind it.
 */
function endsReadinessWait(error: unknown): boolean {
  return (
    isRemoteTransportRefusal(error) ||
    isUnconfirmedSshCommandTermination(error) ||
    error instanceof TopodFenceLostError
  )
}

export type TopodLaunchOwnership = 'launched' | 'reused' | 'blocked'
export type TopodLaunchReadinessResult = TopodReadinessParse & { reusedIncumbent?: boolean }

export async function launchTopodAndAwaitReadiness(
  target: TopodRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
    onLaunchOwnership?: (ownership: TopodLaunchOwnership, spawnedPid?: number | null) => void
  },
  spec: TopodLaunchSpec
): Promise<TopodLaunchReadinessResult> {
  let reusedIncumbent = false
  let reusedPid: number | null = null
  if (isWindowsRemoteHost(target.host)) {
    const slotAnswer = await execTopodRemote(
      target,
      windowsTopodLaunchRuntimeCommand(target.host, spec.remoteInstallDir)
    )
    const slotRuntime = readWindowsTopodSlotRuntime(slotAnswer)
    const slotEntry = readWindowsTopodSlotEntry(slotAnswer, target.host, spec.remoteInstallDir)
    target.onLaunchOwnership?.('launched')
    readWindowsTopodLaunchReport(
      await windowsLaunchReportOutput(
        target,
        windowsTopodLaunchCommand(target.host, spec, slotRuntime, slotEntry)
      )
    )
  } else {
    const launchDetach = target.conn.topodLaunchDetach ?? 'nohup'
    const authSock = await prepareTopodLaunchSshAuth(target, spec.userDataDir)
    const launchCommand = topodLaunchCommand(
      target.host,
      spec,
      launchDetach,
      (await target.conn.topodLaunchEnv?.({ fullVersion: spec.fullVersion })) ?? [],
      authSock.options
    )
    let launchOutput: string
    try {
      launchOutput = await execTopodRemote(target, launchCommand)
    } catch (error) {
      if (
        isSshCommandExitError(error) &&
        error.stdout.split(/\r?\n/u).some((line) => line.trim() === TOPOD_LAUNCH_SPAWNED_MARKER)
      ) {
        target.onLaunchOwnership?.(
          'launched',
          parseLaunchMarkerPid(error.stdout, TOPOD_LAUNCH_SPAWNED_MARKER)
        )
      } else {
        await authSock.handleLaunchError(error, target)
      }
      throw error
    }
    const outputLines = launchOutput.split(/\r?\n/u).map((line) => line.trim())
    if (outputLines.includes(TOPOD_LAUNCH_REUSED_MARKER)) {
      reusedIncumbent = true
      reusedPid = parseReusedIncumbentPid(launchOutput)
      target.onLaunchOwnership?.('reused')
    } else if (outputLines.includes(TOPOD_LAUNCH_SPAWNED_MARKER)) {
      target.onLaunchOwnership?.(
        'launched',
        parseLaunchMarkerPid(launchOutput, TOPOD_LAUNCH_SPAWNED_MARKER)
      )
    }
    await authSock.handleDeferred(outputLines, target, spec.userDataDir)
  }
  const deadline = Date.now() + (target.readinessTimeoutMs ?? TOPOD_STARTUP_READINESS_TIMEOUT_MS)
  const sleep = target.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let last = parseTopodReadinessOutput('')
  let lastWaitError: unknown
  // Always read once, even if client scheduling outlasted the deadline.
  for (let first = true; first || Date.now() < deadline; first = false) {
    target.signal?.throwIfAborted()
    const waitSeconds = Math.min(
      TOPOD_READINESS_WAIT_MAX_SECONDS,
      Math.ceil((deadline - Date.now()) / 1000)
    )
    let output: string
    try {
      output = await execTopodRemote(
        target,
        topodReadinessWaitCommand(target.host, spec.remoteInstallDir, waitSeconds)
      )
    } catch (error) {
      if (endsReadinessWait(error)) {
        throw error
      }
      // Failed reads do not prove launch failure; stopping here could kill a healthy candidate.
      lastWaitError = error
      console.warn(`[topod] readiness wait failed; retrying: ${errorMessage(error)}`)
      await sleep(READINESS_RETRY_PAUSE_MS)
      continue
    }
    target.signal?.throwIfAborted()
    last = parseTopodReadinessWaitOutput(target.host, output)
    if (last.state === 'ready' && reusedIncumbent) {
      let matched = false
      if (reusedPid !== null) {
        try {
          matched = await readinessMatchesReusedIncumbent(target, spec, reusedPid, last.readiness)
        } catch (error) {
          if (endsReadinessWait(error)) {
            throw error
          }
          lastWaitError = error
          console.warn(
            `[topod] readiness metadata validation failed; retrying: ${errorMessage(error)}`
          )
          await sleep(READINESS_RETRY_PAUSE_MS)
          continue
        }
      }
      if (!matched) {
        last = { state: 'pending' }
      } else if (reusedPid !== null) {
        await execTopodRemoteOr(
          target,
          posixRepairVerifiedSlotPidCommand({
            host: target.host,
            userDataDir: spec.userDataDir,
            remoteInstallDir: spec.remoteInstallDir,
            pid: reusedPid,
            runtimeId: last.readiness.runtimeId,
            legacyNodePath: spec.nodePath
          })
        )
      }
    }
    lastWaitError = undefined
    // An exited launch answers as the deadline would, so callers attach the same log tail.
    const launchExited = !reusedIncumbent && topodLaunchExitedDuringWait(target.host, output)
    if (last.state !== 'pending' || launchExited) {
      return reusedIncumbent ? { ...last, reusedIncumbent: true } : last
    }
    await sleep(READINESS_RETRY_PAUSE_MS)
  }
  if (lastWaitError !== undefined) {
    throw lastWaitError
  }
  return reusedIncumbent ? { ...last, reusedIncumbent: true } : last
}

/** The launcher writes its report before exiting nonzero, so a failed launch still names its cause. */
async function windowsLaunchReportOutput(
  target: TopodRemoteExecTarget,
  command: string
): Promise<string> {
  try {
    return await execTopodRemote(target, command)
  } catch (error) {
    // Without a report the command error carries the better diagnostic.
    if (isSshCommandExitError(error) && hasWindowsTopodLaunchReport(error.stdout)) {
      return error.stdout
    }
    throw error
  }
}
