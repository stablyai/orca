import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Duplex } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { copyPath } from '../../../shared/copy-path'
import {
  createSshOperationAbortError,
  type SshExecOptions
} from '../../ssh/connection/ssh-exec-options'
import type { LocalOrcadHostTarget, OrcadHostTransport } from './orcad-host-transport'
import { combineInstallSignals, type RemoteCommandChannel } from './remote-install-transport'

const LOCAL_CHANNEL_CLOSE_GRACE_MS = 2_000
const USE_DETACHED_PROCESS_GROUP = process.platform !== 'win32'

const DEFAULT_LOCAL_TARGET: LocalOrcadHostTarget = {
  kind: 'local',
  id: 'local-orcad',
  label: 'local'
}

type LocalOrcadHostTransportOptions = {
  target?: LocalOrcadHostTarget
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
    const interrupted = closeRequested
    closeRequested = true
    cleanup()
    const finish = (): void => {
      duplex.emit('close', exitCode ?? code, signal)
    }
    if (!interrupted) {
      finish()
      return
    }
    // The shell can close its pipes before a descendant finishes a pending write.
    void forceGroup().then((quiet) => {
      if (quiet) {
        finish()
      } else {
        duplex.destroy(
          Object.assign(new Error('The local command group did not stop.'), {
            sshChannelCloseConfirmed: false
          })
        )
      }
    })
  }
  const onError = (error: Error): void => {
    duplex.destroy(error)
  }
  const ignoreStreamError = (): void => {}
  let closeRequested = false
  let termination: Promise<boolean> | undefined
  const forceGroup = (): Promise<boolean> =>
    (termination ??= forceTerminateProcessTree(child).catch(() => false))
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
      void signalProcessTree(child, 'SIGTERM')
      killTimer = setTimeout(() => {
        killTimer = null
        void forceGroup()
      }, LOCAL_CHANNEL_CLOSE_GRACE_MS)
      killTimer.unref?.()
    }
  })
}

/** Local Linux OrcadHostTransport using @orca/process-host sh -c and async node:fs/promises. */
export function createLocalOrcadHostTransport(
  options: LocalOrcadHostTransportOptions = {}
): OrcadHostTransport {
  const target = options.target ?? DEFAULT_LOCAL_TARGET

  const build = (fence: string | null, operationSignal?: AbortSignal): OrcadHostTransport => {
    const fenced = (command: string): string => (fence ? `${fence} ${command}` : command)
    const combinedSignal = (signal?: AbortSignal): AbortSignal | undefined =>
      combineInstallSignals(operationSignal, signal)
    const runShell = async (
      command: string,
      execOptions: SshExecOptions | undefined,
      closeStdin: boolean
    ): Promise<RemoteCommandChannel> => {
      const activeSignal = combinedSignal(execOptions?.signal)
      if (activeSignal?.aborted) {
        throw createSshOperationAbortError()
      }
      const child = spawnProcess({
        program: 'sh',
        args: ['-c', fenced(command)],
        detached: USE_DETACHED_PROCESS_GROUP
      })
      await once(child, 'spawn')
      const channel = wrapLocalCommandProcess(child)
      // Cancellation can race a caller attaching listeners to the returned channel.
      const ignoreEarlyChannelError = (): void => {}
      channel.on('error', ignoreEarlyChannelError)
      channel.once('close', () => channel.off('error', ignoreEarlyChannelError))
      if (activeSignal?.aborted) {
        const closed = once(channel, 'close')
        channel.close()
        await closed
        throw createSshOperationAbortError()
      }
      const endOnAbort = (): void => {
        channel.close()
        channel.destroy(createSshOperationAbortError())
      }
      activeSignal?.addEventListener('abort', endOnAbort, { once: true })
      child.once('close', () => activeSignal?.removeEventListener('abort', endOnAbort))
      if (closeStdin) {
        child.stdin.end()
      }
      return channel
    }

    const transport: OrcadHostTransport = {
      exec: (command, execOptions) => runShell(command, execOptions, false),
      execWithClosedStdin: (command, execOptions) => runShell(command, execOptions, true),
      withCommandFence: (next) => build(next, operationSignal),
      withOperationSignal: (signal) => build(fence, combinedSignal(signal)),
      operationSignal,
      get cleanupTransport() {
        return operationSignal ? build(fence) : transport
      },
      usesSystemSshTransport: () => false,
      getConnectGeneration: () => 0,
      getTarget: () => target,
      async writeFile(remotePath, contents, fileOptions) {
        const signal = combinedSignal(fileOptions?.signal)
        signal?.throwIfAborted()
        await mkdir(dirname(remotePath), { recursive: true })
        await writeFile(remotePath, contents, { encoding: 'utf8', signal })
        signal?.throwIfAborted()
      },
      async uploadDirectory(localDir, remoteDir, fileOptions) {
        const signal = combinedSignal(fileOptions?.signal)
        signal?.throwIfAborted()
        await mkdir(remoteDir, { recursive: true })
        await copyPath(localDir, remoteDir, {
          recursive: true,
          force: true,
          verbatimSymlinks: true,
          signal
        })
      }
    }
    return transport
  }

  return build(null, options.signal)
}
