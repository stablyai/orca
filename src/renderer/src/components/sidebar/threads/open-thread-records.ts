import { movedRecordLookup, sentRecords } from './thread-keys'
import type { ClosedChoices } from './snooze/closed-choices'
import { snoozeCandidate, type SnoozeCandidate } from './snooze/snooze-candidate'
import { forgetAnsweredRequests } from './snooze/thread-snooze'
import { shallow } from '@/store/shallow'
import { sameThreadTurn } from './thread-provider'
import {
  mergeThread,
  otherRouteKey,
  tabRecord,
  isLaunchRow,
  launchForPane,
  transferTabChoice,
  type DirectHosts,
  type migrateThreadKeys,
  type SavedThread,
  type SidebarThread
} from './thread-record'
import { findChatTab } from './use-settled-chat-stops'
import type { useThreadSnapshots } from './use-thread-snapshots'

/** A settled pane whose record needs no second look until one of these changes. */
export type StableRow = {
  row: SavedThread
  record: SavedThread
  provisional: string
  shown: SidebarThread
}

/** A pane can first report its provider while switching between direct and relayed WSL. */
function matchOtherRoute(
  row: SavedThread,
  provisional: string,
  directHosts: DirectHosts | undefined,
  liveKeys: ReadonlySet<string | undefined> | undefined,
  pendingSaves: ReadonlySet<string>,
  lookup: (key: string) => SavedThread | undefined
): { record: SavedThread; superseded?: string } | undefined {
  if (!directHosts) {
    return
  }
  const key = otherRouteKey(row, directHosts)
  if (!key || liveKeys?.has(key)) {
    return
  }
  const saved = lookup(key)
  if (!saved?.pendingClose && !pendingSaves.has(key) && provisional !== row.key) {
    const pane = otherRouteKey({ key: provisional, host: row.host }, directHosts)
    const candidate = pane && !liveKeys?.has(pane) ? lookup(pane) : undefined
    if (
      candidate &&
      !candidate.pendingClose &&
      !candidate.deleted &&
      (!candidate.provider || candidate.provider === row.provider) &&
      sameThreadTurn(row, candidate) &&
      (!saved || (row.turn && row.turn > (saved.turn || saved.at)))
    ) {
      return { record: candidate, superseded: saved?.key }
    }
  }
  return saved && { record: saved }
}

/** Opening a thread is not activity: until its agent does something it keeps its saved time. */
function openedRow(
  { paneEntry, latestEvent, currentAgentEntry }: SidebarThread,
  row: SavedThread,
  old: SavedThread | undefined,
  prior: SavedThread | undefined
): SavedThread {
  const savedAt = Math.max(old?.at ?? 0, prior?.at ?? 0)
  const active =
    latestEvent ||
    currentAgentEntry ||
    (paneEntry && !(paneEntry.sessionBoundary && paneEntry.hasEarlierTurns))
  if (active || !savedAt) {
    return row
  }
  const resumedAt = row.resumedAt ?? old?.resumedAt ?? prior?.resumedAt
  return { ...row, at: Math.min(row.at, savedAt), resumedAt }
}

const keepsSavedTitle = (thread: SidebarThread) =>
  thread.standInTitle || (isLaunchRow(thread) && !thread.tab.customTitle)

function mergeOpenThread(
  thread: SidebarThread,
  row: SavedThread,
  old: SavedThread | undefined,
  provisional: SavedThread | undefined,
  at: number,
  doneAfterMs: number,
  settled = false
) {
  const record = mergeThread(
    openedRow(thread, row, old, provisional),
    old,
    provisional,
    at,
    !!thread.tab.customTitle,
    keepsSavedTitle(thread),
    settled,
    doneAfterMs
  )
  return record.snoozedUntil === undefined ? record : forgetAnsweredRequests(record, thread)
}

// oxlint-disable-next-line complexity -- one pass that settles each open pane against its saved, moved or deleted record.
export function projectOpenThreads(
  {
    migrated,
    snapshots,
    recent,
    structuredTabs,
    settledStops,
    sentTabs,
    expiryTick,
    doneAfterMs,
    stableRows,
    keepOpenThreads,
    directHosts
  }: {
    migrated: ReturnType<typeof migrateThreadKeys>
    snapshots: ReturnType<typeof useThreadSnapshots>['snapshots']
    recent: ReadonlyMap<string, SavedThread>
    structuredTabs: Parameters<typeof findChatTab>[1]
    settledStops: readonly string[]
    sentTabs: ReadonlyMap<string, string>
    /** Null where open panes never expire. */
    expiryTick: number | null
    doneAfterMs: number
    stableRows: WeakMap<SidebarThread, StableRow>
    keepOpenThreads: boolean
    directHosts?: DirectHosts
  },
  choices: ClosedChoices,
  pendingSaves: ReadonlySet<string>
) {
  const lookup = (key: string) => recent.get(key) ?? choices.get(key) ?? migrated.rows.get(key)
  const hasHistory = recent.size > 0 || migrated.rows.size > 0
  const movedRecord = movedRecordLookup(migrated.rows, recent)
  const liveKeys = directHosts && new Set(snapshots.map(({ row }) => row?.key))
  const updates = new Map(migrated.updates)
  const removed = [...migrated.removed]
  const visible = new Set<string>()
  const records = new Map<string, SavedThread>()
  const unrecorded = new Set<string>()
  const threads: SidebarThread[] = []
  const doneThreads: SidebarThread[] = []
  const terminals: SidebarThread[] = []
  const snoozed: SnoozeCandidate[] = []
  let hasWoke = false
  function addRecord(pane: string, record: SavedThread, thread: SidebarThread) {
    records.set(pane, record)
    if (record.wokeAt !== undefined) {
      hasWoke = true
    }
    if (record.done) {
      doneThreads.push(thread)
    } else if (thread.plainTerminal) {
      terminals.push(thread)
    } else {
      threads.push(thread)
      if (record.snoozedUntil !== undefined) {
        snoozed.push(snoozeCandidate(thread, record, record.snoozedUntil))
      }
    }
  }
  for (const { thread, row } of snapshots) {
    if (!row) {
      unrecorded.add(thread.paneKey)
      threads.push(thread)
      continue
    }
    const mergeTime = expiryTick ?? row.turn ?? row.at
    if (visible.has(row.key)) {
      continue
    }
    visible.add(row.key)
    let old = hasHistory ? lookup(row.key) : undefined
    let provisional =
      hasHistory && row.provider
        ? JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.pane])
        : row.key
    const match = matchOtherRoute(row, provisional, directHosts, liveKeys, pendingSaves, lookup)
    const otherRoute = match?.record
    if (match?.superseded) {
      visible.add(match.superseded)
      removed.push(match.superseded)
    }
    const movedFrom = hasHistory && !old && !otherRoute ? movedRecord(row) : undefined
    const moved = movedFrom && lookup(movedFrom.key)
    if (moved) {
      visible.add(moved.key)
    }
    if (row.tabOnly) {
      const held = moved && pendingSaves.has(moved.key)
      const own = moved && { ...moved, key: held ? moved.key : row.key, workspace: row.workspace }
      if (moved && own && (!held || moved.workspace !== row.workspace)) {
        updates.set(own.key, own)
        if (!held) {
          removed.push(moved.key)
        }
      }
      const record = tabRecord(row, old ?? otherRoute ?? own)
      if (record) {
        addRecord(thread.paneKey, record, thread)
      } else {
        visible.delete(row.key)
      }
      continue
    }
    const launch = launchForPane(
      row,
      thread.tab,
      migrated.tabChoices.get(row.pane),
      directHosts,
      liveKeys
    )
    const cached = old && keepOpenThreads ? stableRows.get(thread) : undefined
    // Only settled records without a pending migration can skip reconciliation.
    if (
      cached &&
      cached.row === row &&
      cached.record === old &&
      !otherRoute &&
      (cached.provisional === row.key || !lookup(cached.provisional)) &&
      !launch &&
      !settledStops.includes(row.key)
    ) {
      addRecord(row.pane, old, cached.shown)
      continue
    }
    let prior = provisional === row.key ? old : lookup(provisional)
    if (otherRoute && !otherRoute.pendingClose && (provisional === row.key || !prior)) {
      provisional = otherRoute.key
      prior = otherRoute
    }
    if (moved && !prior) {
      provisional = moved.key
      prior = moved
    }
    // Activity can retain a closed pane until its events expire.
    const deleted = old?.deleted ? old : prior?.deleted ? prior : null
    if (deleted) {
      const reopened = row.chat
        ? !!findChatTab(row, structuredTabs)
        : row.pane !== deleted.pane || (row.resumedAt ?? 0) > (deleted.resumedAt ?? deleted.at)
      if (!reopened && !(row.turn && row.turn > (deleted.turn || deleted.at))) {
        if (deleted.key !== row.key) {
          updates.set(row.key, {
            ...deleted,
            key: row.key,
            host: row.host,
            workspace: row.workspace,
            provider: row.provider
          })
          removed.push(deleted.key)
        }
        continue
      }
      if (old?.deleted) {
        old = undefined
      }
      if (prior?.deleted) {
        prior = undefined
        if (provisional !== row.key) {
          removed.push(provisional)
        }
      }
    }
    if (provisional !== row.key && prior) {
      visible.add(provisional)
      // Let the pending completion commit or roll back before retiring its key.
      if (pendingSaves.has(provisional)) {
        const incoming = { ...row, key: provisional, host: prior.host }
        const pending = mergeOpenThread(thread, incoming, prior, undefined, mergeTime, doneAfterMs)
        if (pending !== prior) {
          updates.set(provisional, pending)
        }
        addRecord(row.pane, pending, thread)
        continue
      }
      removed.push(provisional)
    }
    let record = mergeOpenThread(
      thread,
      row,
      old,
      prior,
      mergeTime,
      doneAfterMs,
      settledStops.includes(row.key)
    )
    if (launch && !record.pendingClose) {
      visible.add(launch.key)
      record = transferTabChoice(record, launch, pendingSaves.has(launch.key))
      if (shallow(record, launch)) {
        record = launch
      } else {
        removed.push(launch.key)
      }
    }
    if (record !== old && record !== launch) {
      updates.set(record.key, record)
    }
    const shown =
      record.at === thread.latestTimestamp && record.title === thread.paneTitle
        ? thread
        : {
            ...thread,
            latestTimestamp: record.at,
            paneTitle: record.title,
            ...(record.title !== thread.paneTitle && { untitledChat: false })
          }
    addRecord(row.pane, record, shown)
    if (
      keepOpenThreads &&
      record === old &&
      !launch &&
      (!prior || provisional === row.key) &&
      !record.pendingClose
    ) {
      stableRows.set(thread, { row, record, provisional, shown })
    }
  }
  const sent = sentRecords(migrated.rows, recent, sentTabs)
  for (const [key, destination] of sent) {
    if (visible.has(key)) {
      sent.delete(key)
      continue
    }
    // Keep tracking a departing tab until its pending save commits or rolls back.
    visible.add(key)
    const saved = lookup(key) ?? destination
    const moved = {
      ...saved,
      key: pendingSaves.has(key) ? key : destination.key,
      workspace: destination.workspace
    }
    sent.set(key, moved)
    if (moved.key !== key) {
      updates.delete(key)
      removed.push(key)
    }
    if (moved.key !== key || saved.workspace !== moved.workspace) {
      updates.set(moved.key, moved)
    }
  }
  migrated.heldKeys.forEach((key) => visible.add(key))
  return {
    records,
    sent,
    snoozed,
    hasWoke,
    listed: (key: string) => records.has(key) || unrecorded.has(key),
    visible,
    updates,
    removed,
    threads,
    terminals,
    doneThreads
  }
}
