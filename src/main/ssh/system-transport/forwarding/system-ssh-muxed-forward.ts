/** Fallback to an existing authenticated ControlMaster via `-O forward` when standalone `-S none` auth fails. */
import { runProcess } from '@orca/process-host'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SystemSshBuildArgsOptions } from '../system-ssh-args'
import { findSystemSshAsync } from '../system-ssh-binary'
import {
  reserveLocalForwardPort,
  waitForLocalForwardListener
} from './system-ssh-forward-port-reservation'
import {
  buildControlPathQueryArgs,
  buildMuxedLocalForwardCancelArgs,
  formatSshForwardSpec,
  parseControlPath
} from './system-ssh-muxed-forward-cancel'

const SYSTEM_SSH_MUXED_FORWARD_TIMEOUT_MS = 5_000
const SYSTEM_SSH_MUXED_FORWARD_PROBE_TIMEOUT_MS = 2_000
const SYSTEM_SSH_MUXED_FORWARD_PROBE_INTERVAL_MS = 50
const SYSTEM_SSH_MUXED_LIVENESS_POLL_MS = 2_000
const CONTROL_PATH_SCOPE_PROBE_HOST = 'orca-controlpath-probe.invalid'
const SYSTEM_SSH_AUTH_FAILURE =
  /permission denied|keyboard-interactive|authentication failed|too many authentication failures/i
const REFUSED_MUXED_FORWARD = /request failed|port forwarding failed/i
const CONTROL_MASTER_PID = /Master running \(pid=(\d+)\)/i

export type MuxedSystemSshPortForward = {
  localPort: number
  close: () => Promise<void>
  dispose: () => void
}

export type MuxedSystemSshPortForwardOptions = {
  buildArgsOptions?: SystemSshBuildArgsOptions
  onUnexpectedClose?: (detail: string) => void
  livenessPollMs?: number
  forwardTimeoutMs?: number
}

export function isSystemSshAuthFailure(error: unknown): boolean {
  return error instanceof Error && SYSTEM_SSH_AUTH_FAILURE.test(error.message)
}

export function parseControlMasterPid(output: string): number | null {
  const match = CONTROL_MASTER_PID.exec(output)
  if (!match) {
    return null
  }
  const pid = Number.parseInt(match[1], 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

/** Probe whether a user-configured ControlPath varies with HostName rather than sharing one literal socket across hosts. */
export function buildControlPathScopeProbeArgs(queryArgs: readonly string[]): string[] {
  return ['-G', '-o', `HostName=${CONTROL_PATH_SCOPE_PROBE_HOST}`, ...queryArgs.slice(1)]
}

export function buildMuxedControlCheckArgs(controlPath: string): string[] {
  return [
    '-F',
    '/dev/null',
    '-S',
    controlPath.replaceAll('%', '%%'),
    '-O',
    'check',
    '--',
    'orca-muxed-forward-check'
  ]
}

/** Read no config: only add this exact forward, leaving user ssh_config forwards untouched. */
export function buildMuxedLocalForwardArgs(
  controlPath: string,
  localPort: number,
  remoteHost: string,
  remotePort: number
): string[] {
  return [
    '-F',
    '/dev/null',
    '-S',
    controlPath.replaceAll('%', '%%'),
    '-O',
    'forward',
    '-L',
    formatSshForwardSpec(localPort, remoteHost, remotePort),
    '--',
    'orca-muxed-forward'
  ]
}

async function runSsh(
  sshPath: string,
  args: string[],
  timeoutMs = SYSTEM_SSH_MUXED_FORWARD_TIMEOUT_MS
) {
  return runProcess({
    program: sshPath,
    args,
    timeoutMs
  }).catch(() => null)
}

function bestStderrLine(stderr: string): string {
  return (
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .findLast(Boolean) ?? ''
  )
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    return code === 'EPERM'
  }
}

async function isControlPathEndpointScoped(
  sshPath: string,
  queryArgs: readonly string[],
  controlPath: string
): Promise<boolean> {
  const orcaControlPath =
    queryArgs.find((arg) => arg.startsWith('ControlPath='))?.slice('ControlPath='.length) ?? null
  if (orcaControlPath !== null && controlPath === orcaControlPath) {
    return true
  }
  const probe = await runSsh(sshPath, buildControlPathScopeProbeArgs(queryArgs))
  const probePath =
    probe && !probe.timedOut && probe.code === 0 ? parseControlPath(probe.stdout) : null
  return probePath !== null && probePath !== controlPath
}

/** Returns null when multiplexing is unavailable, opted out, shared across hosts, or has no active master. */
export async function tryStartMuxedSystemSshPortForward(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: MuxedSystemSshPortForwardOptions
): Promise<MuxedSystemSshPortForward | null> {
  const buildArgsOptions = options?.buildArgsOptions
  if (
    process.platform === 'win32' ||
    target.systemSshConnectionReuse === false ||
    buildArgsOptions?.disableControlMaster === true
  ) {
    return null
  }
  const sshPath = await findSystemSshAsync()
  if (!sshPath) {
    return null
  }
  const queryArgs = buildControlPathQueryArgs(target, buildArgsOptions)
  const query = await runSsh(sshPath, queryArgs)
  const controlPath =
    query && !query.timedOut && query.code === 0 ? parseControlPath(query.stdout) : null
  if (!controlPath) {
    return null
  }
  if (!(await isControlPathEndpointScoped(sshPath, queryArgs, controlPath))) {
    return null
  }
  const check = await runSsh(sshPath, buildMuxedControlCheckArgs(controlPath))
  if (!check || check.timedOut || check.code !== 0) {
    return null
  }
  const masterPid = parseControlMasterPid(`${check.stderr}\n${check.stdout}`)

  const isMasterAlive = async (): Promise<boolean> => {
    if (masterPid !== null) {
      return isPidAlive(masterPid)
    }
    const status = await runSsh(sshPath, buildMuxedControlCheckArgs(controlPath))
    return Boolean(status && !status.timedOut && status.code === 0)
  }

  const boundPort = await reserveLocalForwardPort(localPort)
  const forwardTimeoutMs = options?.forwardTimeoutMs ?? SYSTEM_SSH_MUXED_FORWARD_TIMEOUT_MS
  let cancelPromise: Promise<void> | null = null
  const cancelOnce = (): Promise<void> => {
    if (!cancelPromise) {
      cancelPromise = (async () => {
        const result = await runSsh(
          sshPath,
          buildMuxedLocalForwardCancelArgs(controlPath, boundPort, remoteHost, remotePort)
        )
        const succeeded =
          Boolean(result && !result.timedOut && result.code === 0) &&
          !REFUSED_MUXED_FORWARD.test(result?.stderr ?? '')
        if (succeeded || !(await isMasterAlive())) {
          return
        }
        const detail = bestStderrLine(result?.stderr ?? '')
        throw new Error(
          `System SSH multiplexed port forward cancel failed${
            !result || result.timedOut ? ' (timed out)' : ` (exit ${result.code})`
          }${detail ? `: ${detail}` : ''}`
        )
      })().catch((error) => {
        cancelPromise = null
        throw error
      })
    }
    return cancelPromise
  }
  const cancelBestEffort = (): Promise<void> => cancelOnce().catch(() => undefined)

  const forward = await runSsh(
    sshPath,
    buildMuxedLocalForwardArgs(controlPath, boundPort, remoteHost, remotePort),
    forwardTimeoutMs
  )
  if (
    !forward ||
    forward.timedOut ||
    forward.code !== 0 ||
    REFUSED_MUXED_FORWARD.test(forward.stderr)
  ) {
    if (!forward || forward.timedOut) {
      await cancelBestEffort()
    }
    const detail = bestStderrLine(forward?.stderr ?? '')
    throw new Error(
      `System SSH multiplexed port forward failed${
        !forward || forward.timedOut ? ' (timed out)' : ` (exit ${forward.code})`
      }${detail ? `: ${detail}` : ''}`
    )
  }

  const listening = await waitForLocalForwardListener(
    boundPort,
    SYSTEM_SSH_MUXED_FORWARD_PROBE_TIMEOUT_MS,
    SYSTEM_SSH_MUXED_FORWARD_PROBE_INTERVAL_MS
  )
  if (!listening) {
    await cancelBestEffort()
    throw new Error(`System SSH multiplexed port forward did not listen on 127.0.0.1:${boundPort}`)
  }

  const stopWatching = watchControlMasterLiveness({
    isMasterAlive,
    masterPid,
    pollMs: options?.livenessPollMs ?? SYSTEM_SSH_MUXED_LIVENESS_POLL_MS,
    onExit: (detail) => options?.onUnexpectedClose?.(detail)
  })

  return {
    localPort: boundPort,
    close: async () => {
      await cancelOnce()
      stopWatching()
    },
    dispose: () => {
      stopWatching()
      void cancelBestEffort()
    }
  }
}

function watchControlMasterLiveness({
  isMasterAlive,
  masterPid,
  pollMs,
  onExit
}: {
  isMasterAlive: () => Promise<boolean>
  masterPid: number | null
  pollMs: number
  onExit: (detail: string) => void
}): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = (): void => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (): void => {
    if (stopped) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      void checkOnce()
    }, pollMs)
    timer.unref?.()
  }
  const checkOnce = async (): Promise<void> => {
    if (stopped) {
      return
    }
    if (!(await isMasterAlive())) {
      if (stopped) {
        return
      }
      stop()
      onExit(
        masterPid !== null
          ? `ControlMaster (pid=${masterPid}) exited`
          : 'ControlMaster is no longer running'
      )
      return
    }
    schedule()
  }
  schedule()
  return stop
}
