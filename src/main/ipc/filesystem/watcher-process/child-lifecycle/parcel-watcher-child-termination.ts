import type { ChildProcess } from 'node:child_process'
import {
  type PendingWatcherUnsubscribe,
  resolvePendingWatcherUnsubscribes
} from '../supervision/parcel-watcher-host-subscriptions'
import { WatcherProcessFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import { RUNTIME_FILE_WATCH_EXIT_DEADLINE_MS as WATCHER_PROCESS_EXIT_DEADLINE_MS } from '../../../../../shared/file-watch/runtime-file-watch-limits'

export const WATCHER_PROCESS_HARD_KILL_DELAY_MS = 5_000

const physicalExitPromises = new WeakMap<ChildProcess, Promise<void>>()
const signalledChildren = new WeakSet<ChildProcess>()

export function wasWatcherChildSignalled(child: ChildProcess): boolean {
  return signalledChildren.has(child)
}

const WATCHER_STDIN_EOF_GRACE_MS = 250

function requestGracefulChildExit(child: ChildProcess): void {
  if (typeof child.send !== 'function' && child.stdin && !child.stdin.destroyed) {
    child.stdin.end()
    // Give stdin-EOF teardown a brief window to release Windows handles cleanly before SIGTERM/TerminateProcess.
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill()
        } catch {
          // Termination deadline handles stuck processes.
        }
      }
    }, WATCHER_STDIN_EOF_GRACE_MS)
    killTimer.unref?.()
    child.once('exit', () => clearTimeout(killTimer))
    child.once('close', () => clearTimeout(killTimer))
    return
  }
  child.kill()
}

/** Sends the graceful signal once; a later awaited termination only escalates and waits. */
export function signalWatcherChild(child: ChildProcess): void {
  signalledChildren.add(child)
  requestGracefulChildExit(child)
}

export function registerWatcherChildPhysicalExit(child: ChildProcess): () => void {
  let resolveExit: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  physicalExitPromises.set(child, promise)
  return resolveExit
}

export function ignoreWatcherTermination(promise: Promise<void>): void {
  void promise.catch(() => undefined)
}

export class WatcherTerminationQueue {
  private current: Promise<void> | null = null

  waitFor<T>(operation: () => Promise<T>): Promise<T> | null {
    // Either idle-termination outcome can leave this supervisor reusable; queued work must recheck state.
    return this.current?.then(operation, operation) ?? null
  }

  getCurrent(): Promise<void> | null {
    return this.current
  }

  track(promise: Promise<void>): Promise<void> {
    const tracked = promise.finally(() => {
      if (this.current === tracked) {
        this.current = null
      }
    })
    this.current = tracked
    ignoreWatcherTermination(tracked)
    return tracked
  }

  resetForTest(): void {
    this.current = null
  }
}

export function terminateWatcherChild(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (exited: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(hardKillTimer)
      clearTimeout(exitDeadlineTimer)
      child.removeListener('exit', onExit)
      child.removeListener('close', onClose)
      resolve(exited)
    }
    const onExit = (): void => finish(true)
    // Spawn failures may close without exit; close still proves all child handles are released.
    const onClose = (): void => finish(true)
    child.once('exit', onExit)
    child.once('close', onClose)
    const hardKillTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The finite deadline below reports termination failure.
      }
    }, WATCHER_PROCESS_HARD_KILL_DELAY_MS)
    hardKillTimer.unref?.()
    const exitDeadlineTimer = setTimeout(() => finish(false), WATCHER_PROCESS_EXIT_DEADLINE_MS)
    exitDeadlineTimer.unref?.()
    if (signalledChildren.has(child)) {
      return
    }
    signalledChildren.add(child)
    try {
      requestGracefulChildExit(child)
    } catch {
      finish(false)
    }
  })
}

export function watcherChildPhysicalExit(child: ChildProcess): Promise<void> {
  return child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : (physicalExitPromises.get(child) ??
        new Promise<void>((resolve) => {
          const finish = (): void => {
            child.removeListener('exit', finish)
            child.removeListener('close', finish)
            resolve()
          }
          child.once('exit', finish)
          child.once('close', finish)
        }))
}

export function createWatcherChildTerminationFailure(child: ChildProcess): WatcherProcessFailure {
  return new WatcherProcessFailure(
    'file watcher process did not exit after termination deadline',
    'supervisor',
    'process_unavailable',
    watcherChildPhysicalExit(child)
  )
}

export async function requireWatcherChildTermination(child: ChildProcess): Promise<void> {
  if (!(await terminateWatcherChild(child))) {
    throw createWatcherChildTerminationFailure(child)
  }
}

export async function terminateIdleWatcherChild(
  child: ChildProcess,
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>,
  onFinished: (exited: boolean) => void
): Promise<void> {
  // Windows directory handles require physical exit, not merely an accepted signal.
  try {
    await requireWatcherChildTermination(child)
    onFinished(true)
  } catch (error) {
    // Idle children retain capacity but cannot double-watch; the owner may remain reusable.
    onFinished(false)
    resolvePendingWatcherUnsubscribes(
      pendingUnsubscribes,
      error instanceof Error ? error : new Error(String(error))
    )
    throw error
  }
  resolvePendingWatcherUnsubscribes(pendingUnsubscribes)
}
