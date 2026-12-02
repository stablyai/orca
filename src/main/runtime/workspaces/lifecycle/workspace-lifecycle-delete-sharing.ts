import type { LifecycleDeleteOptions } from './workspace-lifecycle-command'

/** A reply answers only the same options, the same exact target and the same wait mode. */
export function sharesDeleteReply(
  pending: LifecycleDeleteOptions | undefined,
  next: LifecycleDeleteOptions | undefined
): boolean {
  return (
    pending !== undefined &&
    next !== undefined &&
    pending.key === next.key &&
    pending.subject === next.subject &&
    pending.waits === next.waits
  )
}

/** A forced delete replaces only a still-waiting, unforced delete of the same subject (behind a pause). */
export function replacesQueuedDelete(
  pending: LifecycleDeleteOptions | undefined,
  pendingState: 'queued' | 'running',
  next: LifecycleDeleteOptions | undefined
): boolean {
  return (
    next?.force === true &&
    pendingState !== 'running' &&
    pending?.force !== true &&
    pending?.subject === next.subject
  )
}
