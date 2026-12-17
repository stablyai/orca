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

/** Forced hostGone Sleep supersedes earlier unforced Sleeps; wakes stay queued behind it. */
export function blocksForcedHostGoneSleep(entry: QueuedKind): boolean {
  return entry.state === 'queued' && entry.kind === 'sleep' && entry.command?.force !== true
}

/** Place a forced hostGone Sleep ahead of other queued work, else keep arrival order. */
export function enqueueLifecycleEntry<T extends { state: string; seq: number }>(
  entries: T[],
  entry: T,
  forceSleepFront: boolean
): void {
  if (forceSleepFront) {
    const firstQueued = entries.findIndex((queued) => queued.state === 'queued')
    entries.splice(firstQueued === -1 ? entries.length : firstQueued, 0, entry)
    return
  }
  const after = entries.findIndex((queued) => queued.state === 'queued' && queued.seq > entry.seq)
  entries.splice(after === -1 ? entries.length : after, 0, entry)
}

/** hostGone Sleep may bypass a sleep pause, never an unverifiable delete's observation. */
export function canBypassLifecyclePause(
  pausedKind: string | undefined,
  command: { delete?: { force?: boolean }; force?: boolean }
): boolean {
  return command.delete?.force === true || (command.force === true && pausedKind !== 'delete')
}
