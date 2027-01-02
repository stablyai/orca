import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { ORCAD_LAUNCH_REUSED_MARKER, ORCAD_LAUNCH_SPAWNED_MARKER } from './orcad-remote-pid-marker'
import {
  parseLaunchMarkerPid,
  parseReusedIncumbentPid,
  posixRepairVerifiedSlotPidCommand
} from './orcad-runtime-metadata-parse'
import {
  orcadLaunchCommand,
  parseOrcadReadinessOutput,
  type OrcadLaunchSpec,
  type OrcadReadinessParse
} from './launch/orcad-remote-launch'
import {
  hasWindowsOrcadLaunchReport,
  readWindowsOrcadLaunchReport,
  readWindowsOrcadSlotRuntime,
  readWindowsOrcadSlotEntry,
  windowsOrcadLaunchCommand,
  windowsOrcadLaunchRuntimeCommand
} from './launch/orcad-remote-launch-windows'
import {
  ORCAD_READINESS_WAIT_MAX_SECONDS,
  orcadLaunchExitedDuringWait,
  orcadReadinessWaitCommand,
  parseOrcadReadinessWaitOutput
} from './launch/orcad-remote-readiness-wait'
import type { OrcadHostTransport } from './orcad-host-transport'
import { orcadLaunchBlockTracker } from '../activation/orcad-launch-blocked'
import { readinessMatchesReusedIncumbent } from './launch/orcad-reused-incumbent-readiness'
import { isRemoteTransportRefusal } from './remote-install-transport'
import { prepareOrcadLaunchSshAuth } from './launch/orcad-ssh-auth-sock'
import { errorMessage } from '#shared/errors/error-message'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import {
  currentOrcadFence,
  isOrcadFenceLost,
  OrcadFenceLostError,
  posixOrcadFenceGuard
} from '../activation/orcad-activation-fence-scope'
import { orcadWindowsHomeOpCommand } from './orcad-remote-windows-node'
import { ORCAD_WINDOWS_FENCE_ARG } from '../host-state/orcad-windows-host-fence-ops'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

// Pause even after early host answers to avoid a tight retry loop.
const READINESS_RETRY_PAUSE_MS = 1_000

export type OrcadRemoteExecTarget = {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  /** Locates the runtime store for host-record scripts; required on Windows, unused elsewhere. */
  remoteHome?: string
}

/** A held activation fence must still name this run before any host step. */
export async function execOrcadRemote(
  target: OrcadRemoteExecTarget,
  command: string,
  signal = target.signal,
  beforeDispatch?: () => void,
  readOnly = false,
  holdFenceLock = !readOnly,
  timeoutMs?: number
): Promise<string> {
  const fence = currentOrcadFence()
  const run = (line: string): Promise<string> =>
    execCommand(target.conn, line, {
      wrapCommand: target.host.commandDialect !== 'powershell',
      signal,
      ...(readOnly ? { readOnly } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    })
  try {
    if (!fence) {
      beforeDispatch?.()
      return await run(command)
    }
    if (!isWindowsRemoteHost(target.host)) {
      beforeDispatch?.()
      return await run(`${posixOrcadFenceGuard(fence, { lock: holdFenceLock })} ${command}`)
    }
    // Host ops check ownership internally; other commands need a preceding check.
    if (!command.includes(ORCAD_WINDOWS_FENCE_ARG) && target.remoteHome) {
      await run(orcadWindowsHomeOpCommand(target.host, target.remoteHome, 'fence-check', []))
    }
    beforeDispatch?.()
    return await run(command)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    throw isOrcadFenceLost(error) ? new OrcadFenceLostError() : error
  }
}

/** For a command that changes nothing on the host (see `readOnly`). */
export function readOrcadRemote(target: OrcadRemoteExecTarget, command: string): Promise<string> {
  return execOrcadRemote(target, command, target.signal, undefined, true)
}

/** Readiness waits change nothing on the host, so they check the fence token without taking fd 7. */
export function runOrcadReadinessWait(
  target: OrcadRemoteExecTarget,
  remoteInstallDir: string,
  waitSeconds: number
): Promise<string> {
  const command = orcadReadinessWaitCommand(target.host, remoteInstallDir, waitSeconds)
  return execOrcadRemote(target, command, target.signal, undefined, false, false)
}

/** Only confirmed failures use fallback; unconfirmed failures and lost fences propagate. */
export function execOrcadRemoteOr(
  target: OrcadRemoteExecTarget,
  command: string,
  fallback = ''
): Promise<string> {
  return execOrcadRemote(target, command).catch((error: unknown) => {
    if (isUnconfirmedSshCommandTermination(error) || error instanceof OrcadFenceLostError) {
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

/**
 * A readiness read that failed this way will fail the same way on every retry, so the wait ends.
 * A refused transport (a WSL no-boot connect whose distro stopped) starts nothing more; retrying
 * it until the startup deadline only holds up the user connect queued behind it.
 */
function endsReadinessWait(error: unknown): boolean {
  return (
    isRemoteTransportRefusal(error) ||
    isUnconfirmedSshCommandTermination(error) ||
    error instanceof OrcadFenceLostError
  )
}

export type OrcadLaunchOwnership = 'launched' | 'reused' | 'blocked'
export type OrcadLaunchReadinessResult = OrcadReadinessParse & { reusedIncumbent?: boolean }

export async function launchOrcadAndAwaitReadiness(
  target: OrcadRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
    onLaunchOwnership?: (ownership: OrcadLaunchOwnership, spawnedPid?: number | null) => void
  },
  spec: OrcadLaunchSpec
): Promise<OrcadLaunchReadinessResult> {
  let reusedIncumbent = false
  let reusedPid: number | null = null
  const launchBlocks = orcadLaunchBlockTracker(target.conn, spec.activationRoot, target.host.os)
  if (isWindowsRemoteHost(target.host)) {
    const slotAnswer = await execOrcadRemote(
      target,
      windowsOrcadLaunchRuntimeCommand(target.host, spec.remoteInstallDir)
    )
    const slotRuntime = readWindowsOrcadSlotRuntime(slotAnswer)
    const slotEntry = readWindowsOrcadSlotEntry(slotAnswer, target.host, spec.remoteInstallDir)
    target.onLaunchOwnership?.('launched')
    readWindowsOrcadLaunchReport(
      await windowsLaunchReportOutput(
        target,
        windowsOrcadLaunchCommand(target.host, spec, slotRuntime, slotEntry)
      )
    )
  } else {
    const launchDetach = target.conn.orcadLaunchDetach ?? 'nohup'
    const authSock = await prepareOrcadLaunchSshAuth(target, spec.userDataDir, (t, cmd, ms) =>
      execOrcadRemote(t, cmd, t.signal, undefined, false, true, ms)
    )
    const launchCommand = orcadLaunchCommand(
      target.host,
      spec,
      launchDetach,
      (await target.conn.orcadLaunchEnv?.({ fullVersion: spec.fullVersion })) ?? [],
      { ...authSock.options, setAsideLeftovers: target.conn.orcadSetAsideLeftovers }
    )
    let launchOutput: string
    try {
      launchOutput = await execOrcadRemote(target, launchCommand)
    } catch (error) {
      if (
        isSshCommandExitError(error) &&
        error.stdout.split(/\r?\n/u).some((line) => line.trim() === ORCAD_LAUNCH_SPAWNED_MARKER)
      ) {
        target.onLaunchOwnership?.(
          'launched',
          parseLaunchMarkerPid(error.stdout, ORCAD_LAUNCH_SPAWNED_MARKER)
        )
      } else {
        await authSock.handleLaunchError(error, target)
      }
      throw launchBlocks.refusal(error)
    }
    const outputLines = launchOutput.split(/\r?\n/u).map((line) => line.trim())
    if (outputLines.includes(ORCAD_LAUNCH_REUSED_MARKER)) {
      reusedIncumbent = true
      reusedPid = parseReusedIncumbentPid(launchOutput)
      target.onLaunchOwnership?.('reused')
    } else if (outputLines.includes(ORCAD_LAUNCH_SPAWNED_MARKER)) {
      target.onLaunchOwnership?.(
        'launched',
        parseLaunchMarkerPid(launchOutput, ORCAD_LAUNCH_SPAWNED_MARKER)
      )
    }
    await authSock.handleDeferred(outputLines, target, spec.userDataDir)
  }
  const deadline = Date.now() + (target.readinessTimeoutMs ?? ORCAD_STARTUP_READINESS_TIMEOUT_MS)
  const sleep = target.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let last = parseOrcadReadinessOutput('')
  let lastWaitError: unknown
  // Always read once, even if client scheduling outlasted the deadline.
  for (let first = true; first || Date.now() < deadline; first = false) {
    target.signal?.throwIfAborted()
    const waitSeconds = Math.min(
      ORCAD_READINESS_WAIT_MAX_SECONDS,
      Math.ceil((deadline - Date.now()) / 1000)
    )
    let output: string
    try {
      output = await runOrcadReadinessWait(target, spec.remoteInstallDir, waitSeconds)
    } catch (error) {
      if (endsReadinessWait(error)) {
        throw error
      }
      // Failed reads do not prove launch failure; stopping here could kill a healthy candidate.
      lastWaitError = error
      console.warn(`[orcad] readiness wait failed; retrying: ${errorMessage(error)}`)
      await sleep(READINESS_RETRY_PAUSE_MS)
      continue
    }
    target.signal?.throwIfAborted()
    last = parseOrcadReadinessWaitOutput(target.host, output)
    if (last.state === 'ready' && reusedIncumbent) {
      let matched = false
      if (reusedPid !== null) {
        try {
          matched = await readinessMatchesReusedIncumbent(
            (command) => execOrcadRemote(target, command),
            { host: target.host, spec, pid: reusedPid },
            last.readiness
          )
        } catch (error) {
          if (endsReadinessWait(error)) {
            throw error
          }
          lastWaitError = error
          console.warn(
            `[orcad] readiness metadata validation failed; retrying: ${errorMessage(error)}`
          )
          await sleep(READINESS_RETRY_PAUSE_MS)
          continue
        }
      }
      if (!matched) {
        last = { state: 'pending' }
      } else if (reusedPid !== null) {
        await execOrcadRemoteOr(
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
    const launchExited = !reusedIncumbent && orcadLaunchExitedDuringWait(target.host, output)
    if (last.state !== 'pending' || launchExited) {
      launchBlocks.settle(last.state)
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
  target: OrcadRemoteExecTarget,
  command: string
): Promise<string> {
  try {
    return await execOrcadRemote(target, command)
  } catch (error) {
    // Without a report the command error carries the better diagnostic.
    if (isSshCommandExitError(error) && hasWindowsOrcadLaunchReport(error.stdout)) {
      return error.stdout
    }
    throw error
  }
}
