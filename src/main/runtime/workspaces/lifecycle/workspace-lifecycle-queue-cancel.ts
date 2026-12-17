import type { LifecycleAttempt } from './workspace-lifecycle-command'

type Cancellable = {
  settle: (attempt: LifecycleAttempt) => void
}

type QueuedKind = {
  state: string
  kind: string
  command?: { force?: boolean } | null
}

/** Drop matching queued entries and settle each with `message`. */
export function cancelQueuedEntries<T extends Cancellable>(
  entries: T[],
  match: (entry: T) => boolean,
  message: string
): T[] {
  const cancelled = entries.filter(match)
  if (cancelled.length === 0) {
    return entries
  }
  const drop = new Set(cancelled)
  for (const entry of cancelled) {
    entry.settle({ outcome: 'settled', error: new Error(message), threw: true })
  }
  return entries.filter((entry) => !drop.has(entry))
}

/** Forced hostGone Sleep must not wait behind an earlier unforced Sleep or wake. */
export function blocksForcedHostGoneSleep(entry: QueuedKind): boolean {
  return (
    entry.state === 'queued' &&
    ((entry.kind === 'sleep' && entry.command?.force !== true) || entry.kind === 'wake')
  )
}
