import { spawn, type ChildProcess } from 'node:child_process'
import { Duplex } from 'node:stream'
import type { ClientChannel } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { prepareRemoteCommandForPosixShell } from '../remote-exec/ssh-posix-command-wrapper'
import type { SshExecOptions } from '../connection/ssh-exec-options'
import {
  buildSshArgs,
  buildSshArgsForSocket,
  disablesSshConnectionReuse,
  refreshSystemSshTrust,
  silentSystemSshLoginOptions,
  type SystemSshBuildArgsOptions
} from './system-ssh-args'
import { findSystemSsh } from './system-ssh-binary'
import { createSystemSshEnv } from './system-ssh-env'
import { terminateSystemSsh } from './system-ssh-termination'
import {
  formatOpenSshForwardHost,
  type ControlMasterSocket
} from './forwarding/system-ssh-muxed-forward-cancel'

export type SystemSshCommandChannel = ClientChannel & {
  _process?: ChildProcess
  _closeRequested?: boolean
  /** Only the policy-scoped socket eligible for this channel after refreshing trust. */
  _forwardMaster?: ControlMasterSocket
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
  const login = await refreshSystemSshTrust(
    options?.nonInteractive ? silentSystemSshLoginOptions(options) : options,
    options?.signal
  )
  options?.signal?.throwIfAborted()
  const proc = spawn(sshPath, [...buildSshArgs(target, login), prepared.remoteCommand], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: createSystemSshEnv(
      options?.credentialWait && !login?.nonInteractive
        ? {
            ...login?.env,
            ORCA_SSH_ASKPASS_OPERATION: options.credentialWait.env.ORCA_SSH_ASKPASS_OPERATION
          }
        : login?.env
    )
  })
  const channel = wrapCommandProcess(
    proc,
    prepared.stdinPayload !== undefined,
    login?.lookupReceipt
  )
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
  operation?: AbortSignal,
  confirmation?: { timeoutMs: number } | { onConfirmed: () => void }
): Promise<SystemSshCommandChannel> {
  const signal =
    options.sessionSignal && operation
      ? AbortSignal.any([options.sessionSignal, operation])
      : (options.sessionSignal ?? operation)
  signal?.throwIfAborted()
  const { sshPath } = options
  if (!sshPath || !options.hostKeyPolicy) {
    throw new Error('Missing system SSH login for forwarding')
  }
  const login = await refreshSystemSshTrust(options, signal)
  signal?.throwIfAborted()
  const args = buildSshArgsForSocket(
    target,
    { ...login, keepAlive: true, logChannelFailures: !confirmation },
    options.loginSocket ?? null
  )
  if (destination === 'probe') {
    args.push('echo ORCA-SYSTEM-SSH-OK')
  } else {
    args.splice(
      args.lastIndexOf('--'),
      0,
      ...(confirmation ? ['-o', 'LogLevel=DEBUG2'] : []),
      '-W',
      `${formatOpenSshForwardHost(destination.host)}:${destination.port}`
    )
  }
  const proc = spawn(sshPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: createSystemSshEnv(options.env)
  })
  const channel = wrapCommandProcess(proc, false, login?.lookupReceipt)
  if (options.loginSocket && !disablesSshConnectionReuse(target, login)) {
    channel._forwardMaster = { sshPath, controlPath: options.loginSocket }
  }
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
  if (confirmation && 'timeoutMs' in confirmation) {
    await waitForForwardConfirmation(channel, confirmation.timeoutMs, signal)
  } else if (confirmation) {
    observeForwardConfirmation(channel, confirmation.onConfirmed)
  }
  return channel
}

/** -W has no payload-independent ready event. OpenSSH only reports these
 * confirmations after the server has opened direct-tcpip. Never publish the
 * diagnostic stream or mistake a spawned process for a connected socket. */
function observeForwardConfirmation(
  channel: SystemSshCommandChannel,
  confirmed: () => void
): () => void {
  let partial = ''
  let id: string | undefined
  const stop = (): void => {
    channel.stderr.off('data', read)
    channel.off('close', stop)
  }
  const read = (chunk: Buffer): void => {
    const lines = (partial + chunk.toString()).split(/\r?\n/)
    partial = lines.pop()!.slice(-4096)
    for (const line of lines) {
      const opened = /^debug1: channel (\d+): new (?:stdio-forward )?\[stdio-forward\]/.exec(line)
      if (opened) {
        id = opened[1]
      }
      if (
        /^debug1: mux_client_request_stdio_fwd: master session id: \d+$/.test(line) ||
        (id && line.startsWith(`debug2: channel ${id}: open confirm rwindow `))
      ) {
        stop()
        confirmed()
        return
      }
    }
  }
  channel.stderr.on('data', read)
  channel.once('close', stop)
  return stop
}

function waitForForwardConfirmation(
  channel: SystemSshCommandChannel,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', closed)
      channel.off('error', closed)
      channel.off('close', closed)
      stop()
      channel.stderr.resume()
      if (error) {
        channel.close()
        reject(error)
      } else {
        resolve()
      }
    }
    const closed = (): void => finish(new Error('SSH forwarding channel could not connect'))
    const timer = setTimeout(() => finish(new Error('SSH forwarding channel timed out')), timeoutMs)
    channel.once('error', closed)
    channel.once('close', closed)
    const stop = observeForwardConfirmation(channel, finish)
    signal?.addEventListener('abort', closed, { once: true })
  })
}

function wrapCommandProcess(
  proc: ChildProcess,
  ignoreStdinErrors: boolean,
  receipt?: SystemSshBuildArgsOptions['lookupReceipt']
): SystemSshCommandChannel {
  if (receipt) {
    // The channel can be destroyed before a child has finished checking its host.
    proc.once('close', () => void receipt.dispose())
  }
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
