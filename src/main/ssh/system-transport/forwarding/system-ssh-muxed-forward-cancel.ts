/** A mux forward remains on its master after the client exits; only the master can release it. */
import { runProcess } from '@orca/process-host'
import { buildSshArgs, type SystemSshBuildArgsOptions } from '../system-ssh-args'
import { findSystemSshAsync } from '../system-ssh-binary'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'

const SYSTEM_SSH_MASTER_REQUEST_TIMEOUT_MS = 5_000

export type ControlMasterSocket = { sshPath: string; controlPath: string }

/** Query the socket used by this target's commands. */
export function buildControlPathQueryArgs(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): string[] {
  return ['-G', ...buildSshArgs(target, options)]
}

export function parseControlPath(stdout: string): string | null {
  const path = /^controlpath (.+)$/im.exec(stdout)?.[1]?.trim()
  return path && path.toLowerCase() !== 'none' ? path : null
}

/** The socket this target's commands share; null when they share no login. */
export async function findControlMasterSocket(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): Promise<ControlMasterSocket | null> {
  // Why: Win32-OpenSSH has no multiplexing, so no master there can hold the port.
  const sshPath =
    process.platform === 'win32' ? null : (options?.sshPath ?? (await findSystemSshAsync()))
  if (!sshPath) {
    return null
  }
  const query = await runSsh(sshPath, buildControlPathQueryArgs(target, options))
  const controlPath = query?.code === 0 ? parseControlPath(query.stdout) : null
  return controlPath ? { sshPath, controlPath } : null
}

async function runSsh(sshPath: string, args: string[], signal?: AbortSignal) {
  return runProcess({
    program: sshPath,
    args,
    signal,
    timeoutMs: SYSTEM_SSH_MASTER_REQUEST_TIMEOUT_MS
  }).catch(() => null)
}

/** Read no config: -O forward and cancel also apply its configured forwards, which may belong to the user. */
export async function askControlMaster(
  { sshPath, controlPath }: ControlMasterSocket,
  operation: 'check' | 'forward' | 'cancel',
  forward: readonly string[] = [],
  signal?: AbortSignal
) {
  const result = await runSsh(
    sshPath,
    [
      '-F',
      '/dev/null',
      // Why -S, not -o: an -o value is split on spaces. Doubled: ssh expands `%` tokens in it again.
      '-S',
      controlPath.replaceAll('%', '%%'),
      '-O',
      operation,
      ...forward,
      '--',
      `orca-control-master-${operation}`
    ],
    signal
  )
  // A refused `-O cancel` still exits 0, reporting `master cancel forward request failed`.
  return result?.code === 0 && !result.stderr.includes('request failed') ? result : null
}

export function formatOpenSshForwardHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/** True only when the target master releases the exact forward specification. */
export async function cancelMuxedLocalForward(
  target: SshTarget,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  options?: SystemSshBuildArgsOptions
): Promise<boolean> {
  const master = await findControlMasterSocket(target, options)
  const forward = [
    '-L',
    `127.0.0.1:${localPort}:${formatOpenSshForwardHost(remoteHost)}:${remotePort}`
  ]
  if (!master || !(await askControlMaster(master, 'cancel', forward))) {
    return false
  }
  console.warn(
    `[ssh] Cancelled a forward a previous Orca left on 127.0.0.1:${localPort}, held by its ControlMaster`
  )
  return true
}
