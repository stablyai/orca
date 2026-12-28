import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { connect } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { runSshG } from '../../config/ssh-g-config-resolution'
import { createSshOperationAbortError } from '../../connection/ssh-exec-options'
import {
  appendSshTargetDestinationArgs,
  buildForwardProcessSshArgs,
  refreshSystemSshTrust,
  type SystemSshBuildArgsOptions
} from '../system-ssh-args'
import { findSystemSsh } from '../system-ssh-binary'
import { createSystemSshEnv } from '../system-ssh-env'
import { signalSystemSsh } from '../system-ssh-termination'
import { reserveLocalForwardPort } from './system-ssh-forward-port-reservation'
import { formatOpenSshForwardHost } from './system-ssh-muxed-forward-cancel'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'

export const SYSTEM_SSH_FORWARD_STARTUP_GRACE_MS = 750
export const SYSTEM_SSH_FORWARD_LISTENER_PROBE_INTERVAL_MS = 50
export const SYSTEM_SSH_FORWARD_STOP_TIMEOUT_MS = 2_000
// Bound teardown if runtime never reports exit after SIGKILL; expiry proves no child death.
export const SYSTEM_SSH_FORWARD_POST_KILL_TIMEOUT_MS = 500

type SystemSshPortForwardProcess = {
  process: ChildProcess
  /** Chosen here when requested port is 0. */
  localPort: number
  waitForStartup: () => Promise<void>
  close: () => Promise<void>
  dispose: () => void
}

export function spawnSystemSshPortForward(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: SystemSshBuildArgsOptions
): ChildProcess {
  const sshPath = options?.sshPath ?? findSystemSsh()
  if (!sshPath) {
    throw new Error(
      'No system ssh binary found. Install OpenSSH to use system SSH port forwarding.'
    )
  }
  return spawnProcess({
    program: sshPath,
    args: buildSystemSshPortForwardArgs(target, localPort, remoteHost, remotePort, options),
    // A forward that may ask keeps the desktop's askpass: its `options.env` is the command login's own.
    env: createSystemSshEnv(options?.nonInteractive ? options.env : undefined),
    stdio: ['ignore', 'ignore', 'pipe']
  })
}

export function buildSystemSshPortForwardArgs(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: SystemSshBuildArgsOptions
): string[] {
  const args = buildForwardProcessSshArgs(target, options)
  const destinationIndex = args.lastIndexOf('--')
  // Ignore collisions with configured forwards already held by the main login; ClearAllForwardings would drop our -L too. Probe ours instead.
  const forwardArgs = [
    '-N',
    '-o',
    'ExitOnForwardFailure=no',
    '-L',
    `127.0.0.1:${localPort}:${formatOpenSshForwardHost(remoteHost)}:${remotePort}`
  ]
  if (destinationIndex === -1) {
    args.unshift(...forwardArgs)
  } else {
    // Why: OpenSSH parses options only before `--`; after it, args are the
    // destination and optional remote command.
    args.splice(destinationIndex, 0, ...forwardArgs)
  }
  return args
}

export class ConfiguredForwardError extends Error {}

/** ClearAllForwardings would also remove our own -L or -D. Check before adding it.
 * A command master can take an explicit -O forward without reading any ssh_config.
 */
export async function prepareForwardLogin(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions,
  signal?: AbortSignal
): Promise<SystemSshBuildArgsOptions | undefined> {
  if (options?.hostKeyPolicy) {
    // Match the standalone destination without resolving any command socket or loopback route.
    const args = options.configFile ? ['-F', options.configFile, '-G', '-N'] : ['-G', '-N']
    appendSshTargetDestinationArgs(args, target, {
      aliasClaimedByConfig: options.aliasClaimedByConfig
    })
    const config = await runSshG(args, signal, options.sshPath)
    signal?.throwIfAborted()
    if (!config?.hostname) {
      throw new Error('Could not verify the selected SSH forwarding configuration.')
    }
    if (config.hasConfiguredForwards) {
      throw new ConfiguredForwardError(
        'Cannot isolate the requested SSH forward. Check the forwarding directives in the selected SSH configuration.'
      )
    }
  }
  return refreshSystemSshTrust(options, signal)
}

/** Only managed tunnels may cancel a master's persisted forward; generic fixed-port callers never do. */
export function startSystemSshPortForwardProcess(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: SystemSshBuildArgsOptions,
  signal?: AbortSignal
): Promise<SystemSshPortForwardProcess> {
  signal?.throwIfAborted()
  const orphanArgs =
    localPort === 0
      ? undefined
      : buildSystemSshPortForwardArgs(target, localPort, remoteHost, remotePort, options)
  return reserveLocalForwardPort(localPort, orphanArgs).then(async (boundPort) => {
    const login = await prepareForwardLogin(target, options, signal)
    signal?.throwIfAborted()
    const process = spawnSystemSshPortForward(target, boundPort, remoteHost, remotePort, login)
    stopOnOwnListenFailure(process, boundPort)
    return {
      process,
      localPort: boundPort,
      waitForStartup: () => waitForSystemSshForwardStartup(process, boundPort),
      close: () => waitForSystemSshForwardStop(process),
      dispose: () => {
        try {
          signalSystemSsh(process)
        } catch {
          /* best-effort teardown */
        }
      }
    }
  })
}

/** OpenSSH's report that it could not listen on `localPort`, as opposed to an ssh_config forward. */
function ownListenFailureLine(stderr: string, localPort: number): string | null {
  return (
    new RegExp(`^.*cannot listen to port: ${localPort}(?=\\r?\\n)`, 'm').exec(stderr)?.[0] ?? null
  )
}

/** Without ExitOnForwardFailure, ssh outlives a failed bind of our own listener; end it then. */
function stopOnOwnListenFailure(process: ChildProcess, localPort: number): void {
  let tail = ''
  const stop = (): void => {
    process.stderr?.off('data', onStderr)
  }
  const onStderr = (chunk: Buffer): void => {
    tail = `${tail}${chunk.toString('utf-8')}`.slice(-4096)
    if (ownListenFailureLine(tail, localPort) === null) {
      return
    }
    stop()
    try {
      signalSystemSsh(process)
    } catch {
      /* already exited */
    }
  }
  process.stderr?.on('data', onStderr)
  process.once('exit', stop)
}

/** `listenerTimeoutMs` requires a listener by then instead of accepting a still-silent forward. */
export function waitForSystemSshForwardStartup(
  process: ChildProcess,
  localPort: number,
  listenerTimeoutMs?: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderr = ''
    const stderrDecoder = new StringDecoder('utf8')
    let settled = false
    let probeTimer: ReturnType<typeof setTimeout> | null = null
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = (): void => {
      if (probeTimer) {
        clearTimeout(probeTimer)
      }
      if (graceTimer) {
        clearTimeout(graceTimer)
      }
      signal?.removeEventListener('abort', onAbort)
      process.off('error', onError)
      process.off('exit', onExit)
      process.stderr?.off('data', onStderr)
    }
    const finish = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      callback()
    }
    const onAbort = (): void => finish(() => reject(createSshOperationAbortError()))
    const onStderr = (chunk: Buffer): void => {
      stderr += stderrDecoder.write(chunk)
    }
    const onError = (error: Error): void => {
      finish(() => reject(error))
    }
    const onExit = (code: number | null): void => {
      stderr += stderrDecoder.end()
      finish(() => reject(systemSshForwardError(code, stderr, localPort)))
    }
    const scheduleProbe = (): void => {
      probeTimer = setTimeout(() => {
        probeLocalForward(localPort, signal).then(
          () => finish(resolve),
          () => {
            if (!settled) {
              scheduleProbe()
            }
          }
        )
      }, SYSTEM_SSH_FORWARD_LISTENER_PROBE_INTERVAL_MS)
    }

    process.stderr?.on('data', onStderr)
    process.once('error', onError)
    process.once('exit', onExit)
    graceTimer = setTimeout(() => {
      if (listenerTimeoutMs === undefined) {
        finish(resolve)
        return
      }
      finish(() =>
        reject(
          new Error(
            `System SSH port forward did not listen on 127.0.0.1:${localPort} within ${listenerTimeoutMs}ms`
          )
        )
      )
    }, listenerTimeoutMs ?? SYSTEM_SSH_FORWARD_STARTUP_GRACE_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    scheduleProbe()
  })
}

export function waitForSystemSshForwardStop(process: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    let postKillTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      clearTimeout(escalationTimer)
      clearTimeout(postKillTimer)
      process.off('exit', onExit)
    }
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve()
    }
    const onExit = (): void => finish()
    const hasExited = (): boolean => process.exitCode !== null || process.signalCode !== null
    const kill = (send: () => boolean): void => {
      try {
        const sent = send()
        if (!sent && hasExited()) {
          finish()
        }
      } catch {
        if (hasExited()) {
          finish()
        }
      }
    }
    const escalationTimer = setTimeout(() => {
      // Why: update/reconnect callers must not rebind while a stubborn ssh -L
      // process still owns the local port.
      kill(() => process.kill('SIGKILL'))
      // Lost exit notification must not hang quit forever; this timer bounds teardown without proving death.
      postKillTimer = setTimeout(finish, SYSTEM_SSH_FORWARD_POST_KILL_TIMEOUT_MS)
    }, SYSTEM_SSH_FORWARD_STOP_TIMEOUT_MS)

    // Never signal a reaped pid: the OS may have reassigned it.
    if (hasExited()) {
      finish()
      return
    }
    process.once('exit', onExit)
    kill(() => signalSystemSsh(process))
  })
}

export function systemSshForwardError(
  code: number | null,
  stderr: string,
  localPort?: number
): Error {
  const detail =
    (localPort === undefined ? null : ownListenFailureLine(stderr, localPort)?.trim()) ??
    bestErrorLine(stderr)
  return new Error(
    `System SSH port forward failed${code !== null ? ` (exit ${code})` : ''}${
      detail ? `: ${detail}` : ''
    }`
  )
}

function bestErrorLine(stderr: string): string {
  return (
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .findLast(Boolean) ?? ''
  )
}

function probeLocalForward(localPort: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: localPort })
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
      socket.off('connect', onConnect)
      socket.off('error', onError)
      socket.off('timeout', onTimeout)
    }
    const onAbort = (): void => onError(createSshOperationAbortError())
    const onConnect = (): void => {
      cleanup()
      socket.destroy()
      resolve()
    }
    const onError = (err: Error): void => {
      cleanup()
      socket.destroy()
      reject(err)
    }
    const onTimeout = (): void => {
      cleanup()
      socket.destroy()
      reject(new Error(`Timed out probing local forward on 127.0.0.1:${localPort}`))
    }
    socket.setTimeout(SYSTEM_SSH_FORWARD_LISTENER_PROBE_INTERVAL_MS)
    socket.once('connect', onConnect)
    socket.once('error', onError)
    socket.once('timeout', onTimeout)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    }
  })
}
