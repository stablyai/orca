import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { notifyRuntimeListeners } from '../runtime/events/runtime-listener-delivery'
import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import type { EventEmitter } from 'node:events'
import { constants } from 'node:os'
import type { ProviderGroupIdentity } from './provider-group-orphan-guard'
import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'

export type ProviderInputAtExit = 'watcher-lost' | 'open' | 'closed'

export type ProviderChild = Pick<
  ChildProcessWithoutNullStreams,
  | 'pid'
  | 'stdin'
  | 'stdout'
  | 'stderr'
  | 'connected'
  | 'killed'
  | 'exitCode'
  | 'signalCode'
  | 'kill'
> &
  EventEmitter & {
    /** Actual CLI writer, which differs from the root on the compatibility path. */
    readonly writerPid?: number
    /** Process rows proven before the CLI ran; its leader is the CLI writer. */
    readonly ownership?: { readonly identity: ProviderGroupIdentity }
    /** The launcher's owner-pipe watcher, beside the CLI on the direct path. */
    readonly watcherPid?: number
    /** Bounded Linux scope discovery before the supervised owner starts. */
    readonly ownerScopeReady?: Promise<void>
    waitForClaudeRefresh?: (
      interrupt?: () => void,
      placement?: 'direct' | 'relayed'
    ) => Promise<void> | undefined
    ready?: Promise<void>
    /** The scope failed before the gate opened, so the CLI never ran. */
    readonly scopeFailed?: boolean
    /** Group observation is independent of the real leader's outcome. */
    readonly groupVerdict?: DescendantTreeVerdict
    /** The CLI ran, but its real exit code or signal could not be recovered. */
    readonly outcomeLost?: boolean
    /** State of the CLI's input pipe when a real exit status arrived, or if watcher loss ended it. */
    readonly inputAtExit?: ProviderInputAtExit
    /** Proven root absence; group cleanup alone supplies no CLI wait status. */
    readonly leaderExited?: boolean
    /** Lost outcome or retirement revokes unvalidated numeric signals without proving exit. */
    readonly numericIdentityRetired?: boolean
    /** Detaches an inherited output pipe so surviving descendants never get EPIPE or retain this child. */
    detachInheritedStream?: (stream: 'stdout' | 'stderr') => void
    /** Cancels an asynchronous start before a pid exists; false once a pid exists or start settled. */
    cancelStart?: () => boolean
  }

/** The native owner process: a direct child, or one whose launch completes asynchronously. */
export type ProviderOwnerProcess = Pick<ChildProcess, 'pid' | 'stdout' | 'stderr'> &
  EventEmitter & {
    readonly stdio?: readonly (Readable | Writable | null | undefined)[]
    /** Bounded owner preparation before the bootstrap deadline starts. */
    readonly hostColdStartReady?: Promise<void>
    readonly canceled?: boolean
    readonly onCanceled?: (listener: () => void) => () => void
  }

/** True until Node reaps a directly spawned owner, so its pid (and adopted tree) can't be reused yet; unknown otherwise. */
export function directOwnerUnreaped(owner: ProviderOwnerProcess): boolean | undefined {
  // A host-launched owner reports no exit status of its own, so its reap time is unknown here.
  if (owner.pid === undefined || !('exitCode' in owner) || !('signalCode' in owner)) {
    return undefined
  }
  return owner.exitCode === null && owner.signalCode === null
}

/** Upper bound on waiting for an asynchronous process start before ending the wait as timed out. */
export const PROVIDER_SPAWN_TIMEOUT_MS = 120_000

export type SpawnTrackedTarget = {
  readonly pid?: number | undefined
  readonly ready?: Promise<void>
  readonly spawned?: Promise<void>
}

function pendingSpawn(target: SpawnTrackedTarget): Promise<void> | undefined {
  return target.pid === undefined ? (target.ready ?? target.spawned) : undefined
}

/** Native children expose `pid` only once the CLI runs; a failed launch leaves it unset. */
export async function awaitProviderChildSpawn(child: Pick<ProviderChild, 'ready'>): Promise<void> {
  await child.ready?.catch(() => {})
}

/** Arms `timeoutMs` once the process exists (synchronously if it already does), bounded by 120 s. */
export function armDeadlineAfterSpawn(
  target: SpawnTrackedTarget,
  timeoutMs: number,
  onTimeout: () => void,
  options?: { unref?: boolean; onArm?: () => void }
): () => void {
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (delayMs: number): void => {
    timer = setTimeout(() => {
      if (done) {
        return
      }
      done = true
      timer = undefined
      onTimeout()
    }, delayMs)
    if (options?.unref) {
      timer.unref()
    }
  }
  const arm = (): void => {
    if (done) {
      return
    }
    clearTimeout(timer)
    options?.onArm?.()
    schedule(timeoutMs)
  }
  const wait = pendingSpawn(target)
  if (!wait) {
    arm()
  } else {
    schedule(PROVIDER_SPAWN_TIMEOUT_MS)
    void wait.then(arm, arm)
  }
  return () => {
    done = true
    clearTimeout(timer)
    timer = undefined
  }
}

/** Waits for `target`'s process to exist, bounded by `signal` and the 120 s start limit. */
export function awaitProviderSpawn(
  target: SpawnTrackedTarget,
  signal?: AbortSignal,
  createTimeoutError: () => Error = () => new Error('Agent process start timed out')
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortSignalReason(signal))
  }
  const wait = pendingSpawn(target)
  if (!wait) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const finish = (fn: () => void): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      if (signal) {
        finish(() => reject(abortSignalReason(signal)))
      }
    }
    const timer = setTimeout(
      () => finish(() => reject(createTimeoutError())),
      PROVIDER_SPAWN_TIMEOUT_MS
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    void wait.then(
      () => finish(resolve),
      () => finish(resolve)
    )
  })
}

export type PausableDeadline = {
  readonly signal: AbortSignal
  hold(target: SpawnTrackedTarget): void
  remainingMs(): number
  dispose(): void
}

/** Deadline whose clock pauses while a child waits to spawn, capped at 120 s per hold. */
export function createPausableDeadline(
  timeoutMs: number,
  createError: () => Error,
  controller = new AbortController()
): PausableDeadline {
  let remaining = timeoutMs
  let startedAt = performance.now()
  let heldCount = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const expire = (): void => {
    timer = undefined
    if (!disposed && !controller.signal.aborted) {
      controller.abort(createError())
    }
  }
  const arm = (delayMs: number): void => {
    if (disposed || controller.signal.aborted) {
      return
    }
    clearTimeout(timer)
    startedAt = performance.now()
    timer = setTimeout(expire, delayMs)
  }
  arm(remaining)
  return {
    signal: controller.signal,
    hold(target) {
      const wait = !disposed && !controller.signal.aborted ? pendingSpawn(target) : undefined
      if (!wait) {
        return
      }
      if (heldCount === 0 && timer !== undefined) {
        remaining = Math.max(1, remaining - Math.max(0, performance.now() - startedAt))
        clearTimeout(timer)
        timer = setTimeout(expire, PROVIDER_SPAWN_TIMEOUT_MS)
      }
      heldCount += 1
      const resume = (): void => {
        heldCount = Math.max(0, heldCount - 1)
        if (heldCount === 0 && !disposed && !controller.signal.aborted) {
          arm(remaining)
        }
      }
      void wait.then(resume, resume)
    },
    remainingMs: () =>
      heldCount > 0 || timer === undefined
        ? remaining
        : Math.max(1, remaining - Math.max(0, performance.now() - startedAt)),
    dispose() {
      disposed = true
      clearTimeout(timer)
      timer = undefined
    }
  }
}

export function notifyProviderChild(child: EventEmitter, event: string, ...args: unknown[]): void {
  notifyRuntimeListeners(
    child.rawListeners(event),
    (listener) => listener.apply(child, args),
    `provider ${event}`
  )
}

/** Late transport errors must not retain a launch's closure scope. */
export function ignoreProviderTransportError(): void {}

/** Keeps an inherited child output pipe open, unref'd, and draining without owner listeners so
 *  surviving descendants neither hit EPIPE nor block on a full pipe buffer. */
export function detachInheritedReadable(stream: Readable): void {
  stream.off('error', ignoreProviderTransportError)
  stream.on('error', ignoreProviderTransportError)
  if ('unref' in stream && typeof stream.unref === 'function') {
    stream.unref()
  }
  if (!stream.destroyed && !stream.readableEnded) {
    stream.resume()
  }
}

/** A signal name as an exit reports it (a relay's arrives as a plain string). */
export function isProviderExitSignal(name: string | null): name is NodeJS.Signals {
  return name !== null && Object.hasOwn(constants.signals, name)
}
