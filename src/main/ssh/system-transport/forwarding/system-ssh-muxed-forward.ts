/** Fallback to an existing authenticated ControlMaster via `-O forward` when standalone `-S none` auth fails. */
import { runProcess } from '@orca/process-host'
import { connect } from 'node:net'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SystemSshBuildArgsOptions } from '../system-ssh-args'
import { findSystemSsh } from '../system-ssh-binary'
import { reserveLocalForwardPort } from './system-ssh-forward-port-reservation'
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

async function runSsh(sshPath: string, args: string[]) {
  return runProcess({
    program: sshPath,
    args,
    timeoutMs: SYSTEM_SSH_MUXED_FORWARD_TIMEOUT_MS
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

/** Returns null when multiplexing is unavailable, opted out, or has no active master. */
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
  const sshPath = findSystemSsh()
  if (!sshPath) {
    return null
  }
  const query = await runSsh(sshPath, buildControlPathQueryArgs(target, buildArgsOptions))
  const controlPath = query?.code === 0 ? parseControlPath(query.stdout) : null
  if (!controlPath) {
    return null
  }
  const check = await runSsh(sshPath, buildMuxedControlCheckArgs(controlPath))
  if (check?.code !== 0) {
    return null
  }
  const masterPid = parseControlMasterPid(`${check.stderr}\n${check.stdout}`)

  const boundPort = await reserveLocalForwardPort(localPort)
  let cancelPromise: Promise<void> | null = null
  const cancelOnce = (): Promise<void> => {
    if (!cancelPromise) {
      cancelPromise = runSsh(
        sshPath,
        buildMuxedLocalForwardCancelArgs(controlPath, boundPort, remoteHost, remotePort)
      ).then(() => undefined)
    }
    return cancelPromise
  }

  const forward = await runSsh(
    sshPath,
    buildMuxedLocalForwardArgs(controlPath, boundPort, remoteHost, remotePort)
  )
  if (!forward || forward.code !== 0 || REFUSED_MUXED_FORWARD.test(forward.stderr)) {
    if (!forward) {
      // Timeout may have occurred after the master accepted the forward; release it best-effort.
      await cancelOnce()
    }
    const detail = bestStderrLine(forward?.stderr ?? '')
    throw new Error(
      `System SSH multiplexed port forward failed${forward ? ` (exit ${forward.code})` : ' (timed out)'}${
        detail ? `: ${detail}` : ''
      }`
    )
  }

  const listening = await waitForLocalForwardListener(
    boundPort,
    SYSTEM_SSH_MUXED_FORWARD_PROBE_TIMEOUT_MS
  )
  if (!listening) {
    await cancelOnce()
    throw new Error(`System SSH multiplexed port forward did not listen on 127.0.0.1:${boundPort}`)
  }

  const stopWatching = watchControlMasterLiveness({
    sshPath,
    controlPath,
    masterPid,
    pollMs: options?.livenessPollMs ?? SYSTEM_SSH_MUXED_LIVENESS_POLL_MS,
    onExit: (detail) => options?.onUnexpectedClose?.(detail)
  })

  return {
    localPort: boundPort,
    close: async () => {
      stopWatching()
      await cancelOnce()
    },
    dispose: () => {
      stopWatching()
      void cancelOnce()
    }
  }
}

function watchControlMasterLiveness({
  sshPath,
  controlPath,
  masterPid,
  pollMs,
  onExit
}: {
  sshPath: string
  controlPath: string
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
    if (masterPid !== null) {
      if (!isPidAlive(masterPid)) {
        stop()
        onExit(`ControlMaster (pid=${masterPid}) exited`)
        return
      }
      schedule()
      return
    }
    const check = await runSsh(sshPath, buildMuxedControlCheckArgs(controlPath))
    if (stopped) {
      return
    }
    if (check?.code !== 0) {
      stop()
      onExit('ControlMaster is no longer running')
      return
    }
    schedule()
  }
  schedule()
  return stop
}

function waitForLocalForwardListener(localPort: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let probeTimer: ReturnType<typeof setTimeout> | null = null
    const finish = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadlineTimer)
      if (probeTimer) {
        clearTimeout(probeTimer)
      }
      resolve(ready)
    }
    const deadlineTimer = setTimeout(() => finish(false), timeoutMs)
    const probe = (): void => {
      const socket = connect({ host: '127.0.0.1', port: localPort })
      const cleanup = (): void => {
        socket.off('connect', onConnect)
        socket.off('error', onFailure)
        socket.off('timeout', onFailure)
        socket.destroy()
      }
      const onConnect = (): void => {
        cleanup()
        finish(true)
      }
      const onFailure = (): void => {
        cleanup()
        if (!settled) {
          probeTimer = setTimeout(probe, SYSTEM_SSH_MUXED_FORWARD_PROBE_INTERVAL_MS)
        }
      }
      socket.setTimeout(SYSTEM_SSH_MUXED_FORWARD_PROBE_INTERVAL_MS)
      socket.once('connect', onConnect)
      socket.once('error', onFailure)
      socket.once('timeout', onFailure)
    }
    probe()
  })
}
