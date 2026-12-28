import { Duplex } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'

/** How long a closed wsl.exe child's guest gets to exit on stdin EOF before wsl.exe is killed. */
export const WSL_CHANNEL_CLOSE_GRACE_MS = 2_000

// wsl.exe children inside their close grace, each settled once it leaves; main's quit kills its own.
const closingChildren = new Map<ChildProcessWithoutNullStreams, PromiseWithResolvers<void>>()

function leaveCloseGrace(child: ChildProcessWithoutNullStreams): boolean {
  const closing = closingChildren.get(child)
  closingChildren.delete(child)
  closing?.resolve()
  return closing !== undefined
}

/** App quit: no grace left, so a guest still running after close must not keep wsl.exe up. */
export function killWslChannelsInCloseGrace(): void {
  for (const [child, closing] of closingChildren) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
    closing.resolve()
  }
  closingChildren.clear()
}

/** A process exit kills its non-detached children, so it first lets closing wsl.exe sessions end or time out. */
export async function waitForWslProcessesInCloseGrace(): Promise<void> {
  await Promise.all([...closingChildren.values()].map((closing) => closing.promise))
}

/** Expose wsl.exe stdio as an SSH-style channel; exit reports status and close follows stdio teardown. */
export function wrapWslCommandProcess(child: ChildProcessWithoutNullStreams): RemoteCommandChannel {
  // Only the child emits close, once after exit status, like ssh2.
  const duplex = new Duplex({
    emitClose: false,
    read() {
      child.stdout.resume()
    },
    write(chunk: Buffer, _encoding, done) {
      child.stdin.write(chunk, done)
    },
    final(done) {
      // The opener may have sent and ended stdin itself; a second end would fail, not add EOF.
      if (child.stdin.writableEnded) {
        done()
        return
      }
      // EOF must reach the guest reader, not just this facade.
      child.stdin.end(done)
    }
  })
  let exitCode: number | null = null
  const onStdoutData = (chunk: Buffer): void => {
    // Backpressure: pause wsl.exe instead of buffering a slow consumer's lag in main.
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
  // A guest that exits before draining stdin is reported by its exit code, not EPIPE.
  const ignoreStreamError = (): void => {}
  const cleanup = (): void => {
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
  // Drain errors on unread stderr so they cannot crash main; consumers may add their own listeners.
  child.stderr.on('error', ignoreStreamError)
  child.on('exit', onExit)
  child.on('close', onClose)
  child.on('error', onError)
  const channel: RemoteCommandChannel = Object.assign(duplex, {
    stdin: child.stdin,
    stderr: child.stderr,
    close: () => closeWslProcessAfterEofGrace(child)
  })
  return channel
}

/** End a wsl.exe child's stdin and kill it only if its guest has not exited within the grace. */
export function closeWslProcessAfterEofGrace(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null || closingChildren.has(child)) {
    return
  }
  // EOF first: a guest that exits on its own ends its WSL session; a killed wsl.exe can leave
  // the session behind (a lingering wslhost.exe and Relay), which keeps an idle distro running.
  child.stdin.end()
  closingChildren.set(child, Promise.withResolvers<void>())
  const timer = setTimeout(() => {
    // Quit may already have killed it.
    if (!leaveCloseGrace(child)) {
      return
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }, WSL_CHANNEL_CLOSE_GRACE_MS)
  timer.unref?.()
  child.once('exit', () => {
    clearTimeout(timer)
    leaveCloseGrace(child)
  })
}
