import { KeyedDeadlines } from '#shared/collections/keyed-deadlines'
import { canReopenThread } from '../can-reopen-thread'
import { editSnooze, orderSnoozes } from './snooze-order'
import { noClosedChoices, type ClosedChoices } from './closed-choices'
import { closedThread } from '../closed-thread'
import type { SavedThread, SidebarThread } from '../thread-record'
import { closedDeadline, completionDeadline, settled } from '../thread-rest'
import type { SnoozeCandidate } from './snooze-candidate'

export type ClosedCandidate = {
  row: SavedThread
  worktree: Parameters<typeof closedThread>[1]
  deadline: number
}
type Catalog = Parameters<typeof closedThread>[2]

const completions = new WeakMap<SavedThread, SavedThread>()

function completed(row: SavedThread, deadline: number) {
  let record = completions.get(row)
  if (record?.completionAt !== deadline) {
    record = settled(row, deadline)
    completions.set(row, record)
  }
  return record
}

function sleeping(record: SavedThread, thread: SidebarThread): SnoozeCandidate | undefined {
  if (
    record.snoozedUntil !== undefined &&
    !record.done &&
    !record.archived &&
    canReopenThread(record)
  ) {
    return { thread, record, until: record.snoozedUntil }
  }
  return undefined
}

function project(
  candidates: ClosedCandidate[],
  catalog: Catalog,
  choices: ClosedChoices,
  now: number,
  doneAfterMs: number
) {
  const updates: SavedThread[] = []
  const byPane = new Map<string, SidebarThread>()
  const threads: SidebarThread[] = []
  const doneThreads: SidebarThread[] = []
  let next = Infinity
  const overrides = choices !== noClosedChoices
  let woke = 0
  let previous: SidebarThread | undefined
  const sleepers: SnoozeCandidate[] = []
  for (const candidate of candidates) {
    const row = overrides ? (choices.get(candidate.row.key) ?? candidate.row) : candidate.row
    const deadline = row === candidate.row ? candidate.deadline : closedDeadline(row, doneAfterMs)
    if (deadline > now && deadline < next) {
      next = deadline
    }
    const record = deadline <= now ? completed(row, deadline) : row
    // An unreachable protected pane or a chat still marked unused can appear done without persisting that choice.
    if (record !== row && !row.unused && completionDeadline(row, doneAfterMs) <= now) {
      updates.push(record)
    }
    const repo =
      previous &&
      previous.worktree.repoId === candidate.worktree.repoId &&
      previous.saved?.host === row.host
        ? previous.repo
        : undefined
    const thread = closedThread(record, candidate.worktree, catalog, repo)
    previous = thread
    byPane.set(thread.paneKey, thread)
    const list = record.done || record.archived ? doneThreads : threads
    list.push(thread)
    if (record.wokeAt !== undefined) {
      woke++
    }
    if (record.snoozedUntil !== undefined) {
      const item = sleeping(record, thread)
      if (item) {
        sleepers.push(item)
      }
    }
  }
  const snoozed = sleepers.length ? orderSnoozes(sleepers) : null
  return {
    byPane,
    updates,
    threads,
    doneThreads,
    next,
    woke,
    snoozed,
    initial: choices
  }
}

/** `deadlines` is only built once a change needs it. */
type Group = ReturnType<typeof project> & { deadlines?: KeyedDeadlines }

function currentRecord(group: Group, choices: ClosedChoices, base: SavedThread) {
  if (choices === group.initial) {
    return base
  }
  const choice = choices.get(base.key)
  return choice && choice !== group.initial.get(base.key) ? choice : base
}

function revise(
  group: Group,
  changes: readonly SavedThread[],
  previous: ClosedChoices,
  choices: ClosedChoices,
  now: number,
  doneAfterMs: number
) {
  let { threads, doneThreads, woke, snoozed, next, deadlines } = group
  let rebuildDeadlines = false
  for (const row of changes) {
    const pane = `history:${row.key}`
    const thread = group.byPane.get(pane)
    const base = thread?.saved
    if (!thread || !base) {
      continue
    }
    const old = currentRecord(group, previous, base)
    const deadline = closedDeadline(row, doneAfterMs)
    if (deadline <= now) {
      return undefined
    }
    const priorDeadline = closedDeadline(old, doneAfterMs)
    if (priorDeadline !== deadline) {
      if (deadlines) {
        deadlines.set(row.key, Number.isFinite(deadline) ? deadline : undefined)
      } else if (priorDeadline === next && deadline > next) {
        rebuildDeadlines = true
      } else {
        next = Math.min(next, deadline)
      }
    }
    woke += Number(row.wokeAt !== undefined) - Number(old.wokeAt !== undefined)
    const wasDone = Boolean(old.done || old.archived)
    const done = Boolean(row.done || row.archived)
    const before = sleeping(old, thread)
    const after = sleeping(row, thread)
    if (before) {
      snoozed = editSnooze(snoozed, before, true)
    }
    if (after) {
      snoozed = editSnooze(snoozed, after, false)
    }
    if (wasDone !== done) {
      const from = wasDone ? doneThreads : threads
      const rest = from.filter((item) => item !== thread)
      threads = done ? rest : [...threads, thread]
      doneThreads = done ? [...doneThreads, thread] : rest
    }
  }
  // Only postponing the current minimum requires an index of the other deadlines.
  if (rebuildDeadlines) {
    const entries: [string, number][] = []
    for (const { saved } of group.byPane.values()) {
      if (saved) {
        const at = closedDeadline(currentRecord(group, choices, saved), doneAfterMs)
        if (Number.isFinite(at)) {
          entries.push([saved.key, at])
        }
      }
    }
    deadlines = KeyedDeadlines.fromUniqueEntries(entries)
  }
  return {
    ...group,
    deadlines,
    next: deadlines?.next ?? next,
    threads,
    doneThreads,
    woke,
    snoozed
  }
}

export function createClosedProjection(
  candidates: ClosedCandidate[],
  catalog: Catalog,
  doneAfterMs: number
) {
  let previous: ClosedChoices | undefined
  let group: Group | undefined
  return (choices: ClosedChoices, now: number) => {
    const delta = previous && choices.changesSince(previous)
    group =
      group && previous && delta && now < group.next
        ? revise(group, delta, previous, choices, now, doneAfterMs)
        : undefined
    group ??= project(candidates, catalog, choices, now, doneAfterMs)
    previous = choices
    const snapshot = group
    const records = {
      choices,
      base: snapshot.byPane,
      hasWoke: snapshot.woke > 0,
      get(pane: string) {
        const row = snapshot.byPane.get(pane)?.saved
        return row && currentRecord(snapshot, choices, row)
      },
      *values() {
        for (const { saved } of snapshot.byPane.values()) {
          if (saved) {
            yield currentRecord(snapshot, choices, saved)
          }
        }
      }
    }
    const { threads, doneThreads, next, updates } = group
    return { threads, doneThreads, next, updates, records, snoozed: group.snoozed }
  }
}
