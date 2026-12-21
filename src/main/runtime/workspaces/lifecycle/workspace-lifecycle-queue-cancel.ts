import {
  WORKSPACE_LIFECYCLE_PAUSED_ERROR,
  type LifecycleAttempt
} from './workspace-lifecycle-command'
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
  entries: (QueuedKind & Cancellable)[]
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

export const SUPERSEDED_BY_HOST_GONE_SLEEP_ERROR = 'superseded_by_host_gone_sleep'

/** Forced hostGone Sleep supersedes earlier unforced Sleeps; wakes stay queued behind it. */
export function blocksForcedHostGoneSleep(entry: QueuedKind): boolean {
  return entry.state === 'queued' && entry.kind === 'sleep' && entry.command?.force !== true
}

/** Refusal for a Sleep binding out of seq order: superseded by a later forced Sleep, or a forced Sleep behind a later running one. */
export function lateSleepRefusal<T extends QueuedKind & { seq: number }>(
  entries: readonly T[],
  seq: number,
  command: { kind: string; force?: boolean }
): string | null {
  const laterSleep = (forced: boolean, states: readonly string[]) =>
    entries.some(
      (entry) =>
        states.includes(entry.state) &&
        entry.kind === 'sleep' &&
        (entry.command?.force === true) === forced &&
        entry.seq > seq
    )
  if (
    command.kind === 'sleep' &&
    command.force !== true &&
    laterSleep(true, ['queued', 'running'])
  ) {
    return SUPERSEDED_BY_HOST_GONE_SLEEP_ERROR
  }
  if (command.kind === 'sleep' && command.force === true && laterSleep(false, ['running'])) {
    return WORKSPACE_LIFECYCLE_PAUSED_ERROR
  }
  return null
}

function isQueuedForcedSleep(entry: QueuedKind): boolean {
  return entry.state === 'queued' && entry.kind === 'sleep' && entry.command?.force === true
}

/** Place a forced hostGone Sleep ahead of ordinary work, keeping forced Sleep FIFO order. */
export function enqueueLifecycleEntry<T extends QueuedKind & { seq: number }>(
  entries: T[],
  entry: T,
  forceSleepFront: boolean
): void {
  if (forceSleepFront) {
    let firstQueued = -1
    let afterForced = -1
    for (let i = 0; i < entries.length; i += 1) {
      const queued = entries[i]
      if (queued.state !== 'queued') {
        continue
      }
      if (firstQueued === -1) {
        firstQueued = i
      }
      if (isQueuedForcedSleep(queued)) {
        afterForced = i + 1
      }
    }
    const at = afterForced !== -1 ? afterForced : firstQueued === -1 ? entries.length : firstQueued
    entries.splice(at, 0, entry)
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

/** Forced Sleeps queued behind an unverifiable delete/close must refuse so batch peers settle. */
export function cancelForcedSleepsBehindFence<T extends QueuedKind & Cancellable>(
  entries: T[]
): T[] {
  return cancelQueuedEntries(
    entries,
    (entry) => isQueuedForcedSleep(entry),
    WORKSPACE_LIFECYCLE_PAUSED_ERROR
  )
}

/** hostGone Sleep may bypass only a sleep pause; delete/close observation stays required. */
export function canBypassLifecyclePause(
  pausedKind: string | undefined,
  command: { delete?: { force?: boolean }; force?: boolean }
): boolean {
  return command.delete?.force === true || (command.force === true && pausedKind === 'sleep')
}

/** Forced Sleep admitted after a close/delete fence must refuse, not wait on observation. */
export function forcedSleepFencedByPause(
  pausedKind: string | undefined,
  command: { force?: boolean } | null
): boolean {
  return command?.force === true && (pausedKind === 'close' || pausedKind === 'delete')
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
    // Close/delete pauses fence forced Sleep; refuse queued ones so batch peers settle.
    if (headKind === 'close' || headKind === 'delete') {
      queue.entries = cancelForcedSleepsBehindFence(queue.entries)
    }
    return
  }
  if (headKind === 'delete' && !result.threw) {
    queue.paused = null
    onDeletedSettled()
    return
  }
  // Successful hostGone Sleep clears the sleep pause it bypassed; refusals do not.
  if (
    headKind === 'sleep' &&
    command.force === true &&
    !result.threw &&
    result.outcome === 'settled' &&
    queue.paused?.kind === 'sleep' &&
    forcedSleepClearsPause(result.value)
  ) {
    queue.paused = null
  }
}

/** A refused Sleep returns a failure value; only a settled attempt clears the old pause. */
function forcedSleepClearsPause(value: unknown): boolean {
  return !hasFailure(value) || value.failure === undefined
}

function hasFailure(value: unknown): value is { failure?: unknown } {
  return typeof value === 'object' && value !== null && 'failure' in value
}
