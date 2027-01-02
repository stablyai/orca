// OpenSSH maps ENOSPC/EDQUOT to generic SFTP failure; host free space supplies the diagnosis.

import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { RemoteInstallTransport } from '../remote-install-transport'
import { dfAvailableKb, formatKb } from '../../host-state/remote-filesystem-space'
import { execHostCommand } from '../../../ssh/remote-exec/remote-host-exec'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination,
  type SshCommandExitError
} from '../../../ssh/remote-exec/remote-exec-command'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'

const DIAGNOSIS_TIMEOUT_MS = 15_000
const SSH_FX_FAILURE = 4
// Partial writes may consume room; only an effectively full filesystem proves exhaustion.
const EXHAUSTED_KB = 1024
// Fully written files that fail their check: the room they take up must not pass for the cause.
const DIGEST_FAILURE = /ORCA_NODE_RUNTIME_HASH_MISMATCH|failed its digest check/u

export class RemoteInstallOutOfSpaceError extends Error {
  constructor(
    readonly remotePath: string,
    readonly availableKb: number,
    readonly neededKb: number,
    cause: unknown
  ) {
    super(
      `The host is out of disk space: the filesystem holding ${remotePath} has ` +
        `${formatKb(availableKb)} free, and Orca needs about ${formatKb(neededKb)} to install ` +
        'its server there. Free up space on the host (or raise your disk quota), then connect again.',
      { cause }
    )
    this.name = 'RemoteInstallOutOfSpaceError'
  }
}

export function remoteFreeSpaceProbeCommand(remotePath: string): string {
  return (
    `p=${quotePosixShell(remotePath)}; ` +
    `while [ ! -d "$p" ] && [ "$p" != / ] && [ "$p" != . ]; do p=$(dirname "$p"); done; ` +
    `df -Pk "$p" 2>/dev/null | tail -n 1`
  )
}

/** What the command printed, without the command its message quotes, which names the markers too. */
function commandOutput(error: SshCommandExitError): string {
  const printed = error.message.split(` failed (exit ${error.exitCode}): `).slice(1)
  return [error.stdout, ...printed].join('\n')
}

/** Match uploadDirectory: follow the root, skip interior symlinks. */
export async function localTreeBytes(path: string, root = true): Promise<number> {
  const info = await (root ? stat(path) : lstat(path))
  if (info.isSymbolicLink()) {
    return 0
  }
  if (!info.isDirectory()) {
    return info.size
  }
  let total = 0
  for (const entry of await readdir(path)) {
    total += await localTreeBytes(join(path, entry), false)
  }
  return total
}

/**
 * Diagnose a generic SFTP failure or a failed host command (tar, cp) only on proven lack of room;
 * preserve lost or aborted transfers.
 */
export async function explainRemoteInstallWriteFailure(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  remotePath: string,
  neededBytes: () => Promise<number>,
  error: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  const commandFailed = isSshCommandExitError(error)
  const sftpFailed = error instanceof Error && 'code' in error && error.code === SSH_FX_FAILURE
  if (
    isWindowsRemoteHost(host) ||
    signal?.aborted ||
    !(commandFailed || sftpFailed) ||
    (commandFailed && DIGEST_FAILURE.test(commandOutput(error))) ||
    isUnconfirmedSshCommandTermination(error)
  ) {
    return error
  }
  try {
    const [line, needed] = await Promise.all([
      execHostCommand(conn, host, remoteFreeSpaceProbeCommand(remotePath), {
        signal,
        timeoutMs: DIAGNOSIS_TIMEOUT_MS
      }),
      neededBytes()
    ])
    const availableKb = dfAvailableKb(line.trim().split(/\r?\n/u).at(-1))
    const neededKb = Math.ceil(needed / 1024)
    // A failed command removes its partial files first, so the room it lacked can look free again.
    const lackingKb = commandFailed ? neededKb : Math.min(neededKb, EXHAUSTED_KB)
    return availableKb !== null && availableKb < lackingKb
      ? new RemoteInstallOutOfSpaceError(remotePath, availableKb, neededKb, error)
      : error
  } catch {
    return error
  }
}
