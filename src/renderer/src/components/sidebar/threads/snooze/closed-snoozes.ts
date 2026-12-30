import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { canReopenThread } from '../can-reopen-thread'
import type { UnifiedThreads } from '../unified/unified-threads-store'
import type { SidebarThread } from '../thread-record'
import type { SnoozeCandidate } from './snooze-candidate'
import type { SnoozeOrder } from './snooze-order'

export const newestClosed = (a: SidebarThread, b: SidebarThread) =>
  b.latestTimestamp - a.latestTimestamp ||
  (a.paneKey < b.paneKey ? -1 : a.paneKey === b.paneKey ? 0 : 1)

type Summary = {
  count: number
  row?: SidebarThread
  home?: ExecutionHostId
  multiple: boolean
}
const empty: Summary = { count: 0, multiple: false }

// A folded section only needs the visible count and whether home rows need host names.
export function createSnoozeScope(
  placed: (thread: SidebarThread) => SidebarThread,
  shown: (thread: SidebarThread) => boolean
) {
  const cache = new WeakMap<NonNullable<SnoozeOrder>, Summary>()
  function summarize(tree: SnoozeOrder): Summary {
    if (!tree) {
      return empty
    }
    const cached = cache.get(tree)
    if (cached) {
      return cached
    }
    const left = summarize(tree.left)
    const right = summarize(tree.right)
    const row = placed(tree.item.thread)
    const visible = shown(row)
    const own =
      visible && isThreadHomeWorktree(row.worktree)
        ? getWorktreeExecutionHostId(row.worktree, undefined)
        : undefined
    const home = own ?? left.home ?? right.home
    const summary = {
      count: left.count + right.count + Number(visible),
      row: visible ? row : undefined,
      home,
      multiple:
        left.multiple ||
        right.multiple ||
        (left.home !== undefined && left.home !== home) ||
        (right.home !== undefined && right.home !== home)
    }
    cache.set(tree, summary)
    return summary
  }
  return (tree: SnoozeOrder, open: readonly Pick<SnoozeCandidate, 'thread' | 'until'>[]) => {
    const summary = summarize(tree)
    const visible: SidebarThread[] = []
    const times: number[] = []
    for (const { thread, until } of open) {
      const row = placed(thread)
      if (shown(row)) {
        visible.push(row)
        times.push(until)
      }
    }
    let rows: SidebarThread[] | undefined
    return {
      length: visible.length + summary.count,
      visible,
      summary,
      rows() {
        if (!tree || !summary.count) {
          return visible
        }
        if (rows) {
          return rows
        }
        const result: SidebarThread[] = []
        let i = 0
        function append(branch: SnoozeOrder): void {
          if (!branch) {
            return
          }
          const { count, row } = summarize(branch)
          if (!count) {
            return
          }
          append(branch.left)
          if (row) {
            while (i < visible.length && times[i] <= branch.item.until) {
              result.push(visible[i++])
            }
            result.push(row)
          }
          append(branch.right)
        }
        append(tree)
        while (i < visible.length) {
          result.push(visible[i++])
        }
        rows = result
        return result
      }
    }
  }
}
export type ScopedSnoozes = ReturnType<ReturnType<typeof createSnoozeScope>>

type ClosedList = Pick<UnifiedThreads, 'closed' | 'closedSnoozes' | 'records'>

// The list sorts active rows separately. Keep sleepers out of that input without revisiting them on every wake.
export function createAwakeSelector() {
  let previous: ClosedList | undefined
  let awake: readonly SidebarThread[] = []
  return (state: ClosedList) => {
    const { closed, closedSnoozes, records } = state
    if (previous?.closed === closed && previous.closedSnoozes === closedSnoozes) {
      previous = state
      return awake
    }
    const before = previous?.records.closedRecords
    const after = records.closedRecords
    const delta =
      previous?.closed === closed && before && after && before.base === after.base
        ? after.choices.changesSince(before.choices)
        : undefined
    if (!closedSnoozes) {
      awake = closed
    } else if (previous && after && delta) {
      const entering: SidebarThread[] = []
      const leaving = new Set<SidebarThread>()
      for (const row of delta) {
        const key = `history:${row.key}`
        const thread = after.base.get(key)
        if (!thread || !canReopenThread(row) || row.done || row.archived) {
          continue
        }
        const asleep = previous.records.get(key)?.snoozedUntil !== undefined
        if (asleep && row.snoozedUntil === undefined) {
          entering.push(thread)
        } else if (!asleep && row.snoozedUntil !== undefined) {
          leaving.add(thread)
        }
      }
      if (leaving.size) {
        awake = awake.filter((thread) => !leaving.has(thread))
      }
      if (entering.length) {
        awake = awake.concat(entering)
      }
    } else {
      awake = closed.filter((thread) => records.get(thread.paneKey)?.snoozedUntil === undefined)
    }
    previous = state
    return awake
  }
}
