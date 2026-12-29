import {
  readActivityInboxThreadSnapshot,
  type ActivityThreadInputs
} from '../../activity/threads/activity-thread-projection'
import { sameSnoozeBaseline } from './snooze/thread-snooze'
import { createHistoryUpdates } from './thread-history-updates'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { shallow } from '@/store/shallow'
import {
  threadReplacements,
  watchThreadReplacements
} from '../../activity/threads/activity-thread-replacements'
import { recordThreadChanges } from './unified/unified-threads-store'
import { inventoryChanges } from './thread-inventory-changes'
import { describe, type SidebarThread } from './thread-record'
import { representedThread, sidebarThreads, visibleThread, workerThread } from './sidebar-threads'
import { indexWorkers, updateWorker, workerContext } from './unified/worker-attention'
import { threadAgentStatus, threadCornerMark, threadMark } from './unified/thread-mark'

type Inputs = Parameters<typeof sidebarThreads>
type Delta = NonNullable<ReturnType<typeof threadReplacements>>

function handle(thread: SidebarThread) {
  return (
    thread.currentAgentEntry?.terminalHandle ??
    thread.paneEntry?.terminalHandle ??
    thread.latestEvent?.entry.terminalHandle
  )
}

function buildInventory([snapshot, names, title, isBot]: Inputs) {
  const rows = sidebarThreads(snapshot, names, title, isBot)
  const visible = new Set(rows)
  const live = new Map<string, SidebarThread>()
  const handles = new Map<string, string | undefined>()
  const workers: SidebarThread[] = []
  const workerIndexes = new Map<string, number>()
  for (const thread of snapshot.allThreads) {
    const key = thread.paneKey
    if (visible.has(thread)) {
      live.set(key, thread)
    } else if (workerThread(thread, snapshot.storeData.runtimeAgentOrchestrationByPaneKey)) {
      workerIndexes.set(key, workers.length)
      workers.push(thread)
    }
    const id = handle(thread)
    if (id) {
      handles.set(id, handles.has(id) ? undefined : key)
    }
  }
  return {
    snapshot,
    names,
    title,
    isBot,
    rows,
    live,
    handles,
    workers,
    workerIndexes,
    attentionIndex: indexWorkers(snapshot.storeData.runtimeAgentOrchestrationByPaneKey, workers),
    cursor: snapshot.storeData.agentStatusByPaneKey.projection.changeCursor(),
    layout: { marks: 0, corners: 0, statuses: 0 }
  }
}

type Inventory = ReturnType<typeof buildInventory> & { index?: Delta['index'] }

function firstAt(rows: SidebarThread[], time: number) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid].latestTimestamp > time) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

// Activity precedes overflow and stand-ins on ties, in the builder's original source order.
function replaceRow(
  rows: SidebarThread[],
  before: SidebarThread,
  after: SidebarThread,
  index: Delta['index'] | undefined
) {
  let from = firstAt(rows, before.latestTimestamp)
  while (from < rows.length && rows[from] !== before) {
    from++
  }
  if (from === rows.length) {
    return false
  }
  rows.splice(from, 1)
  let to = firstAt(rows, after.latestTimestamp)
  const order = index?.get(after.paneKey)?.order ?? Infinity
  while (
    rows[to]?.latestTimestamp === after.latestTimestamp &&
    (index?.get(rows[to].paneKey)?.order ?? Infinity) < order
  ) {
    to++
  }
  rows.splice(to, 0, after)
  return true
}

function sameOpenRecord(before: SidebarThread, after: SidebarThread) {
  const prior = describe(before, undefined)
  const next = describe(after, undefined)
  // The unified history protects all open panes, including newly settled ones.
  if (prior && next) {
    next.protectedFromCompletion = prior.protectedFromCompletion
  }
  return shallow(prior, next)
}

// oxlint-disable-next-line complexity -- patches the last inventory; each branch is a change that needs the full rebuild instead.
function refresh(
  old: Inventory,
  [snapshot, names, title, isBot]: Inputs,
  historyUpdates?: (keys: ReadonlySet<string>) => SidebarThread[] | null
): boolean {
  const { storeData, allThreads } = snapshot
  if (
    names !== old.names ||
    title !== old.title ||
    isBot !== old.isBot ||
    old.snapshot.storeData.activityClearedAtByPaneKey !== storeData.activityClearedAtByPaneKey
  ) {
    return false
  }
  const keys = inventoryChanges(old.snapshot.storeData, storeData, old.cursor)
  if (!keys) {
    return false
  }
  for (const key of keys) {
    if (!old.live.has(key) && !old.workerIndexes.has(key)) {
      return false
    }
  }
  const runtime = storeData.runtimeAgentOrchestrationByPaneKey
  let reindex = runtime !== old.snapshot.storeData.runtimeAgentOrchestrationByPaneKey
  if (!historyUpdates && old.snapshot.allThreads === allThreads && !reindex) {
    return true
  }
  const delta = historyUpdates ? undefined : threadReplacements(old.snapshot.allThreads, allThreads)
  if (!delta && old.snapshot.allThreads !== allThreads) {
    return false
  }
  let attentionIndex = old.attentionIndex
  let rows = old.rows
  let workers = old.workers
  const layout = { ...old.layout }
  const index = historyUpdates ? undefined : (delta?.index ?? old.index)
  const replacements = historyUpdates ? historyUpdates(keys) : delta?.replacements
  if (replacements === null) {
    return false
  }
  for (const thread of replacements ?? []) {
    const key = thread.paneKey
    const workerIndex = old.workerIndexes.get(key)
    if (workerIndex !== undefined) {
      if (
        !workerThread(thread, storeData.runtimeAgentOrchestrationByPaneKey) ||
        handle(workers[workerIndex]) !== handle(thread)
      ) {
        return false
      }
      const prior = workers[workerIndex]
      if (!runtime[key] && workerContext(prior) !== workerContext(thread)) {
        reindex = true
      }
      if (!reindex) {
        attentionIndex = updateWorker(attentionIndex, thread, old.attentionIndex)
      }
      if (
        prior.worktree === thread.worktree &&
        prior.repo === thread.repo &&
        prior.agentType === thread.agentType &&
        prior.currentAgentState === thread.currentAgentState &&
        sameSnoozeBaseline(prior, thread) &&
        describe(prior, undefined)?.key === describe(thread, undefined)?.key &&
        workerContext(prior) === workerContext(thread)
      ) {
        continue
      }
      if (workers === old.workers) {
        workers = workers.slice()
      }
      workers[workerIndex] = thread
      continue
    }
    const row = old.live.get(key)
    if (
      !row ||
      row.tab.id !== thread.tab.id ||
      handle(row) !== handle(thread) ||
      !representedThread(thread, getTerminalTabOwners(storeData.tabsByWorktree)) ||
      !visibleThread(thread, storeData, isBot)
    ) {
      return false
    }
    if (!historyUpdates) {
      const prior = old.index?.get(key)?.thread ?? row
      const beforeMark = threadMark(prior)
      const afterMark = threadMark(thread)
      if (Boolean(beforeMark) !== Boolean(afterMark)) {
        layout.marks++
      }
      if (threadCornerMark(prior, beforeMark) !== threadCornerMark(thread, afterMark)) {
        layout.corners++
      }
      if (threadAgentStatus(prior) !== threadAgentStatus(thread)) {
        layout.statuses++
      }
    }
    // A state or preview change alone belongs to the mounted row, not saved history.
    if (
      row.tab === thread.tab &&
      row.worktree === thread.worktree &&
      row.repo === thread.repo &&
      row.agentType === thread.agentType &&
      row.paneTitle === thread.paneTitle &&
      row.latestTimestamp === thread.latestTimestamp &&
      // With the list hidden there is no presentation index to carry a wake-only change.
      sameSnoozeBaseline(row, thread) &&
      sameOpenRecord(row, thread)
    ) {
      continue
    }
    if (rows === old.rows) {
      rows = rows.slice()
    }
    if (!replaceRow(rows, row, thread, index)) {
      return false
    }
    old.live.set(key, thread)
  }
  old.rows = rows
  old.workers = workers
  old.index = index
  old.attentionIndex = reindex
    ? indexWorkers(
        runtime,
        workers.map((worker) => index?.get(worker.paneKey)?.thread ?? worker)
      )
    : attentionIndex
  if (!historyUpdates && !shallow(layout, old.layout)) {
    old.layout = layout
  }
  return true
}

function presentation(index: Inventory['index']) {
  const cache = new WeakMap<SidebarThread, SidebarThread>()
  return (row: SidebarThread) => {
    const latest = index?.get(row.paneKey)?.thread
    if (!latest || latest === row || row.saved || row.plainTerminal) {
      return row
    }
    if (
      !row.waitingWorkers &&
      row.paneTitle === latest.paneTitle &&
      row.latestTimestamp === latest.latestTimestamp
    ) {
      return latest
    }
    let shown = cache.get(row)
    if (!shown) {
      shown = { ...row, ...latest, paneTitle: row.paneTitle, latestTimestamp: row.latestTimestamp }
      cache.set(row, shown)
    }
    return shown
  }
}

export function createSidebarThreadSelector() {
  let old: Inventory | undefined
  let present = presentation(undefined)
  let background: ReturnType<typeof createHistoryUpdates> | undefined
  return (inputs: ActivityThreadInputs, title: string, isBot: Inputs[3], historyOnly: boolean) => {
    const previous = old?.index
    const priorRows = old?.snapshot.allThreads
    const { storeData, chatNames } = inputs
    const resume = !historyOnly && background !== undefined
    if (!historyOnly) {
      background = undefined
    }
    const snapshot =
      historyOnly && old
        ? { storeData, allThreads: old.snapshot.allThreads }
        : readActivityInboxThreadSnapshot(inputs)
    const args: Inputs = [snapshot, chatNames, title, isBot]
    const updates = historyOnly ? (background ??= createHistoryUpdates()) : undefined
    if (!old || resume || !refresh(old, args, updates && ((keys) => updates(inputs, keys)))) {
      const full = historyOnly && old ? readActivityInboxThreadSnapshot(inputs) : snapshot
      old = buildInventory([full, chatNames, title, isBot])
      if (historyOnly) {
        background = createHistoryUpdates()
      }
    } else {
      old.snapshot = snapshot
      old.cursor = storeData.agentStatusByPaneKey.projection.changeCursor()
    }
    if (historyOnly) {
      // Resume rebuilds the inbox. Keep only the inventory needed to record background turns.
      old.snapshot = { storeData, allThreads: [] }
    } else {
      watchThreadReplacements(snapshot.allThreads)
    }
    const { rows, workers, workerIndexes, handles, attentionIndex, index, layout } = old
    if (previous !== index) {
      const next = presentation(index)
      const delta = index && priorRows && threadReplacements(priorRows, snapshot.allThreads)
      if (delta && delta.index === index) {
        recordThreadChanges(present, next, delta.replacements)
      }
      present = next
    }
    return { rows, workers, workerIndexes, handles, attentionIndex, layout, present }
  }
}
