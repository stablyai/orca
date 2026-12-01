import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Duplex } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { copyPath } from '../../../shared/copy-path'
import {
  createSshOperationAbortError,
  type SshExecOptions
} from '../../ssh/connection/ssh-exec-options'
import type { LocalOrcadHostTarget, OrcadHostTransport } from './orcad-host-transport'
import type { RemoteCommandChannel } from './remote-install-transport'

const LOCAL_CHANNEL_CLOSE_GRACE_MS = 2_000
const USE_DETACHED_PROCESS_GROUP = process.platform !== 'win32'

function signalLocalProcessTree(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals
): boolean {
  if (USE_DETACHED_PROCESS_GROUP && typeof child.pid === 'number' && child.pid > 0) {
    try {
      process.kill(-child.pid, signal)
      return true
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ESRCH'
      ) {
        return false
      }
    }
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    return false
  }
  try {
    return child.kill(signal)
  } catch {
    return false
  }
}

const DEFAULT_LOCAL_TARGET: LocalOrcadHostTarget = {
  kind: 'local',
  id: 'local-orcad',
  label: 'local'
}

type LocalOrcadHostTransportOptions = {
  target?: LocalOrcadHostTarget
  /** Test seam; production spawns through @orca/process-host. */
  spawn?: PipedProcessSpawner
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

/** Wrap a local child process as a RemoteCommandChannel matching the WSL/SSH channel contract. */
function wrapLocalCommandProcess(child: ChildProcessWithoutNullStreams): RemoteCommandChannel {
  const duplex = new Duplex({
    emitClose: false,
    read() {
      child.stdout.resume()
    },
    write(chunk: Buffer, _encoding, done) {
      child.stdin.write(chunk, done)
    },
    final(done) {
      child.stdin.end(done)
    }
  })
  let exitCode: number | null = null
  const onStdoutData = (chunk: Buffer): void => {
    if (!duplex.push(chunk)) {
      child.stdout.pause()
    }
  }
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    exitCode = code
    duplex.emit('exit', code, signal)
  }
  const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
    cleanup()
    duplex.emit('close', exitCode ?? code, signal)
  }
  const onError = (error: Error): void => {
    duplex.destroy(error)
  }
  const ignoreStreamError = (): void => {}
  let closeRequested = false
  let killTimer: ReturnType<typeof setTimeout> | null = null
  const clearKillTimer = (): void => {
    if (killTimer) {
      clearTimeout(killTimer)
      killTimer = null
    }
  }
  const cleanup = (): void => {
    clearKillTimer()
    child.stdout.off('data', onStdoutData)
    child.off('exit', onExit)
    child.off('close', onClose)
    child.off('error', onError)
    child.stdout.off('error', onError)
  }
  child.stdout.on('data', onStdoutData)
  child.stdout.on('end', () => duplex.push(null))
  child.stdout.on('error', onError)
  child.stdin.on('error', ignoreStreamError)
  child.stderr.on('error', ignoreStreamError)
  child.on('exit', onExit)
  child.on('close', onClose)
  child.on('error', onError)
  return Object.assign(duplex, {
    stdin: child.stdin,
    stderr: child.stderr,
    close: () => {
      if (closeRequested) {
        return
      }
      closeRequested = true
      child.stdin.end()
      if (!signalLocalProcessTree(child, 'SIGTERM')) {
        return
      }
      killTimer = setTimeout(() => {
        killTimer = null
        signalLocalProcessTree(child, 'SIGKILL')
      }, LOCAL_CHANNEL_CLOSE_GRACE_MS)
      killTimer.unref?.()
    }
  })
}

/** Local Linux OrcadHostTransport using @orca/process-host sh -c and async node:fs/promises. */
export function createLocalOrcadHostTransport(
  options: LocalOrcadHostTransportOptions = {}
): OrcadHostTransport {
  const spawn = options.spawn ?? spawnProcess
  const target = options.target ?? DEFAULT_LOCAL_TARGET
  const env = options.env

  const build = (fence: string | null): OrcadHostTransport => {
    const fenced = (command: string): string => (fence ? `${fence} ${command}` : command)
    const runShell = async (
      command: string,
      execOptions: SshExecOptions | undefined,
      closeStdin: boolean
    ): Promise<RemoteCommandChannel> => {
      const activeSignal =
        options.signal && execOptions?.signal
          ? AbortSignal.any([options.signal, execOptions.signal])
          : (options.signal ?? execOptions?.signal)
      if (activeSignal?.aborted) {
        throw createSshOperationAbortError()
      }
      const child = spawn({
        program: 'sh',
        args: ['-c', fenced(command)],
        ...(USE_DETACHED_PROCESS_GROUP ? { detached: true } : {}),
        ...(env ? { env } : {})
      })
      const channel = wrapLocalCommandProcess(child)
      const endOnAbort = (): void => {
        channel.close()
        channel.destroy(createSshOperationAbortError())
      }
      activeSignal?.addEventListener('abort', endOnAbort, { once: true })
      channel.once('close', () => activeSignal?.removeEventListener('abort', endOnAbort))
      const spawnError = (error: Error): void => {
        channel.destroy(error)
      }
      channel.on('error', spawnError)
      try {
        await once(child, 'spawn')
      } finally {
        channel.off('error', spawnError)
      }
      if (closeStdin) {
        child.stdin.end()
      }
      return channel
    }

    return {
      exec: (command, execOptions) => runShell(command, execOptions, false),
      execWithClosedStdin: (command, execOptions) => runShell(command, execOptions, true),
      withCommandFence: (next) => build(next),
      usesSystemSshTransport: () => false,
      getConnectGeneration: () => 0,
      getTarget: () => target,
      async writeFile(remotePath, contents, fileOptions) {
        if (fileOptions?.signal?.aborted || options.signal?.aborted) {
          throw createSshOperationAbortError()
        }
        await mkdir(dirname(remotePath), { recursive: true })
        await writeFile(remotePath, contents, {
          encoding: 'utf8',
          ...(fileOptions?.signal ? { signal: fileOptions.signal } : {})
        })
      },
      async uploadDirectory(localDir, remoteDir, fileOptions) {
        if (fileOptions?.signal?.aborted || options.signal?.aborted) {
          throw createSshOperationAbortError()
        }
        await mkdir(remoteDir, { recursive: true })
        await copyPath(localDir, remoteDir, {
          recursive: true,
          force: true,
          verbatimSymlinks: true
        })
        if (fileOptions?.signal?.aborted || options.signal?.aborted) {
          throw createSshOperationAbortError()
        }
      }
    }
  }

  return build(null)
}
