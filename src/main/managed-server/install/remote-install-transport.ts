import type { Duplex, Readable, Writable } from 'node:stream'
import type { SshRemoteFileOptions } from '../../ssh/file-transfer/ssh-remote-file-options'
import type { SshExecOptions } from '../../ssh/connection/ssh-exec-options'

type RemoteFileWriteOptions = SshRemoteFileOptions & { signal?: AbortSignal }

/** exit reports the host status; close follows when the channel is gone. */
export type RemoteCommandChannel = Duplex & {
  readonly stdin: Writable
  readonly stderr: Readable
  /** The command runs in a shell other commands share, so it can hang where a new process answers. */
  readonly reusedShell?: true
  close(): void
}

export type RemoteInstallTransport = {
  readonly operationSignal?: AbortSignal
  /** Local work can be cancelled while owner-checked lock release still needs to run. */
  readonly cleanupTransport?: RemoteInstallTransport
  exec(command: string, options?: SshExecOptions): Promise<RemoteCommandChannel>
  /** For commands that send no input; WSL can reuse a process. */
  execWithClosedStdin?(command: string, options?: SshExecOptions): Promise<RemoteCommandChannel>
  usesSystemSshTransport(): boolean
  /** Changes whenever the underlying transport is replaced; scopes per-transport verdicts. */
  getConnectGeneration(): number
  writeFile(remotePath: string, contents: string, options?: RemoteFileWriteOptions): Promise<void>
  uploadDirectory(
    localDir: string,
    remoteDir: string,
    options?: RemoteFileWriteOptions
  ): Promise<void>
}

/**
 * The transport will start no command now: a no-boot WSL connect whose distro stopped (its stop
 * fence), or a cancelled operation. Retrying only spins, so lock waits and probes stop at once.
 */
export function isRemoteTransportRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' ||
      ('transportRefused' in error && error.transportRefused === true))
  )
}

export function combineInstallSignals(
  operation?: AbortSignal,
  signal?: AbortSignal
): AbortSignal | undefined {
  return operation && signal && operation !== signal
    ? AbortSignal.any([operation, signal])
    : (operation ?? signal)
}
