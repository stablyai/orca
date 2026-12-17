import type { LifecycleAttempt } from './workspace-lifecycle-command'
import type { WorkspaceLifecycleKind } from '../../../../shared/sidebar-list/feed-facts/workspace-lifecycle-hints'

type Cancellable = {
  settle: (attempt: LifecycleAttempt) => void
}

type QueuedKind = {
  state: string
  kind: string
  command?: { force?: boolean } | null
}

type PauseSlot = {
  paused: { kind: WorkspaceLifecycleKind; observe: (() => Promise<void>) | null } | null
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

function isQueuedForcedSleep(entry: QueuedKind): boolean {
  return entry.state === 'queued' && entry.kind === 'sleep' && entry.command?.force === true
}

/** Place a forced hostGone Sleep ahead of other queued work, else keep arrival order. */
export function enqueueLifecycleEntry<T extends QueuedKind & { seq: number }>(
  entries: T[],
  entry: T,
  forceSleepFront: boolean
): void {
  if (forceSleepFront) {
    const firstQueued = entries.findIndex((queued) => queued.state === 'queued')
    entries.splice(firstQueued === -1 ? entries.length : firstQueued, 0, entry)
    return
  }
  // Late lookups must not insert ordinary work ahead of an already-queued forced Sleep.
  const start = entries.findIndex(
    (queued) => queued.state === 'queued' && !isQueuedForcedSleep(queued)
  )
  const from = start === -1 ? entries.length : start
  let after = -1
  for (let i = from; i < entries.length; i += 1) {
    const queued = entries[i]
    if (queued.state === 'queued' && queued.seq > entry.seq) {
      after = i
      break
    }
  }
  entries.splice(after === -1 ? entries.length : after, 0, entry)
}

/** hostGone Sleep may bypass only a sleep pause; delete/close observation stays required. */
export function canBypassLifecyclePause(
  pausedKind: string | undefined,
  command: { delete?: { force?: boolean }; force?: boolean }
): boolean {
  return command.delete?.force === true || (command.force === true && pausedKind === 'sleep')
}

/** Update pause/settling after a command finishes running at the head. */
export function applyLifecycleHeadResult(
  queue: PauseSlot,
  headKind: WorkspaceLifecycleKind,
  command: { force?: boolean; observe?: () => Promise<void> },
  result: LifecycleAttempt,
  onDeletedSettled: () => void
): void {
  if (result.outcome === 'unverifiable') {
    queue.paused = { kind: headKind, observe: command.observe ?? null }
    return
  }
  if (headKind === 'delete' && !result.threw) {
    queue.paused = null
    onDeletedSettled()
    return
  }
  // Successful hostGone Sleep clears the sleep pause it bypassed.
  if (
    headKind === 'sleep' &&
    command.force === true &&
    !result.threw &&
    result.outcome === 'settled' &&
    queue.paused?.kind === 'sleep'
  ) {
    queue.paused = null
  }
}
