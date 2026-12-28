import { spawn, type ChildProcess } from 'node:child_process'
import { Duplex } from 'node:stream'
import type { ClientChannel } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { prepareRemoteCommandForPosixShell } from '../remote-exec/ssh-posix-command-wrapper'
import type { SshExecOptions } from '../connection/ssh-exec-options'
import {
  buildSshArgs,
  buildSshArgsForSocket,
  refreshSystemSshTrust,
  type SystemSshBuildArgsOptions
} from './system-ssh-args'
import { findSystemSsh } from './system-ssh-binary'
import { createSystemSshEnv } from './system-ssh-env'
import { terminateSystemSsh } from './system-ssh-termination'
import { formatOpenSshForwardHost } from './forwarding/system-ssh-muxed-forward-cancel'

export type SystemSshCommandChannel = ClientChannel & {
  _process?: ChildProcess
  _closeRequested?: boolean
}

export type SystemSshCommandOptions = SshExecOptions &
  SystemSshBuildArgsOptions & {
    /** For commands that send no input: Windows OpenSSH can hang after remote exit while its stdin pipe stays open. */
    closeStdin?: boolean
  }

export async function spawnSystemSshCommand(
  target: SshTarget,
  command: string,
  options?: SystemSshCommandOptions
): Promise<SystemSshCommandChannel> {
  const sshPath = options?.sshPath ?? findSystemSsh()
  if (!sshPath) {
    throw new Error(
      'No system ssh binary found. Install OpenSSH to use ProxyUseFdpass, FIDO2 keys, or ControlMaster.'
    )
  }

  const prepared = prepareRemoteCommandForPosixShell(command, options)
  const login = await refreshSystemSshTrust(options, options?.signal)
  options?.signal?.throwIfAborted()
  const proc = spawn(sshPath, [...buildSshArgs(target, login), prepared.remoteCommand], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: createSystemSshEnv(options?.env)
  })
  const channel = wrapCommandProcess(proc, prepared.stdinPayload !== undefined)
  if (options?.closeStdin) {
    proc.stdin!.end(prepared.stdinPayload)
  }
  return channel
}

/** A single direct-tcpip stream. Unlike -L/-D, -W works with ClearAllForwardings
 * and the command login's authenticated socket without opening a listener. */
export async function openSystemSshForwardChannel(
  target: SshTarget,
  destination: { host: string; port: number } | 'probe',
  options: SystemSshBuildArgsOptions,
  signal?: AbortSignal
): Promise<SystemSshCommandChannel> {
  signal?.throwIfAborted()
  const { sshPath } = options
  if (!sshPath || !options.hostKeyPolicy) {
    throw new Error('Missing system SSH login for forwarding')
  }
  const login = await refreshSystemSshTrust(options, signal)
  signal?.throwIfAborted()
  const args = buildSshArgsForSocket(
    target,
    { ...login, keepAlive: true, logChannelFailures: true },
    options.loginSocket ?? null
  )
  if (destination === 'probe') {
    args.push('echo ORCA-SYSTEM-SSH-OK')
  } else {
    args.splice(
      args.lastIndexOf('--'),
      0,
      '-W',
      `${formatOpenSshForwardHost(destination.host)}:${destination.port}`
    )
  }
  const proc = spawn(sshPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: createSystemSshEnv(options.env)
  })
  const channel = wrapCommandProcess(proc, false)
  const close = (): void => channel.close()
  if (destination === 'probe') {
    proc.stdin.end()
  }
  signal?.addEventListener('abort', close, { once: true })
  channel.once('close', () => {
    signal?.removeEventListener('abort', close)
    // Closing a deferred browser socket destroys its duplex before the child exits.
    if (proc.exitCode === null && proc.signalCode === null) {
      close()
    }
  })
  return channel
}

function wrapCommandProcess(
  proc: ChildProcess,
  ignoreStdinErrors: boolean
): SystemSshCommandChannel {
  const duplex = new Duplex({
    read() {
      proc.stdout?.resume()
    },
    write(chunk, encoding, cb) {
      proc.stdin!.write(chunk, encoding, cb)
    },
    final(cb) {
      // EOF must reach the remote reader, not just this local facade.
      proc.stdin!.end(cb)
    }
  })
  const channel = duplex as unknown as SystemSshCommandChannel

  const mutableChannel = channel as unknown as {
    stdin: NodeJS.WritableStream
    stderr: NodeJS.ReadableStream
    _process?: ChildProcess
    _closeRequested?: boolean
    close: () => void
  }
  mutableChannel.stdin = proc.stdin!
  mutableChannel.stderr = proc.stderr!
  mutableChannel._process = proc
  mutableChannel.close = () => {
    mutableChannel._closeRequested = true
    terminateSystemSsh(proc)
  }

  const cleanupProcessListeners = (): void => {
    proc.stdout!.off('data', onStdoutData)
    proc.stdout!.off('end', onStdoutEnd)
    proc.off('exit', onExit)
    proc.off('close', onClose)
    proc.off('error', onProcessError)
    proc.stdin!.off('error', onStreamError)
    proc.stdout!.off('error', onStreamError)
  }
  const fail = (err: Error): void => {
    cleanupProcessListeners()
    duplex.destroy(err)
  }
  const onStdoutData = (data: Buffer): void => {
    // Pause OpenSSH when the local consumer lags so downloads cannot accumulate in main-process memory.
    if (!duplex.push(data)) {
      proc.stdout!.pause()
    }
  }
  const onStdoutEnd = (): void => {
    duplex.push(null)
  }
  const onExit = (code: number | null, signal?: NodeJS.Signals | null): void => {
    channel.emit('exit', code, signal)
  }
  const onClose = (code: number | null, signal?: NodeJS.Signals | null): void => {
    cleanupProcessListeners()
    channel.emit('close', code, signal)
  }
  const onProcessError = (err: Error): void => {
    fail(err)
  }
  const onStreamError = (err: Error): void => {
    fail(err)
  }

  proc.stdout!.on('data', onStdoutData)
  proc.stdout!.on('end', onStdoutEnd)
  proc.on('exit', onExit)
  proc.on('close', onClose)
  proc.on('error', onProcessError)
  // An early SSH exit owns the diagnostic; a broken pipe writing our script must not mask it.
  proc.stdin!.on('error', ignoreStdinErrors ? () => {} : onStreamError)
  proc.stdout!.on('error', onStreamError)

  return channel
}
