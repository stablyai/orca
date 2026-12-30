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
    /** Instance-bound Windows tree termination for children whose OS handle lives off-thread. */
    readonly terminateWindowsTree?: (site: string) => Promise<boolean>
    /** Detaches an inherited output pipe so surviving descendants never get EPIPE or retain this child. */
    detachInheritedStream?: (stream: 'stdout' | 'stderr') => void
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

/** Native children expose `pid` only once the CLI runs; a failed launch leaves it unset. */
export async function awaitProviderChildSpawn(child: ProviderChild): Promise<void> {
  await child.ready?.catch(() => {})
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
