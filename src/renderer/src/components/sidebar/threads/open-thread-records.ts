import type { ClosedChoices } from './snooze/closed-choices'
import { snoozeCandidate, type SnoozeCandidate } from './snooze/snooze-candidate'
import { forgetAnsweredChildren } from './snooze/thread-snooze'
import { sameThreadTurn } from './thread-provider'
import {
  mergeThread,
  otherRouteKey,
  pendingLaunchForPane,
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
  launchKey?: string
  shown: SidebarThread
}

// oxlint-disable-next-line complexity -- one pass that settles each open pane against its saved, moved or deleted record.
export function projectOpenThreads(
  {
    migrated,
    snapshots,
    recent,
    structuredTabs,
    settledStops,
    expiryTick,
    stableRows,
    keepOpenThreads,
    directHosts
  }: {
    migrated: ReturnType<typeof migrateThreadKeys>
    snapshots: ReturnType<typeof useThreadSnapshots>['snapshots']
    recent: ReadonlyMap<string, SavedThread>
    structuredTabs: Parameters<typeof findChatTab>[1]
    settledStops: readonly string[]
    /** Null where open panes never expire. */
    expiryTick: number | null
    stableRows: WeakMap<SidebarThread, StableRow>
    keepOpenThreads: boolean
    directHosts?: DirectHosts
  },
  choices: ClosedChoices,
  pendingSaves: ReadonlySet<string>
) {
  const lookup = (key: string) => recent.get(key) ?? choices.get(key) ?? migrated.rows.get(key)
  const hasHistory = recent.size > 0 || migrated.rows.size > 0
  const liveKeys = directHosts && new Set(snapshots.map(({ row }) => row?.key))
  let launchKey: string | undefined
  const lookupLaunch = (key: string) => {
    launchKey = key
    return lookup(key)
  }
  const updates = new Map(migrated.updates)
  const removed = [...migrated.removed]
  const visible = new Set<string>()
  const records = new Map<string, SavedThread>()
  const unrecorded = new Set<string>()
  const threads: SidebarThread[] = []
  const doneThreads: SidebarThread[] = []
  const snoozed: SnoozeCandidate[] = []
  let hasWoke = false
  function addRecord(pane: string, record: SavedThread, thread: SidebarThread, done = record.done) {
    records.set(pane, record)
    if (record.wokeAt !== undefined) {
      hasWoke = true
    }
    if (done) {
      doneThreads.push(thread)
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
    // Tabs of a server reached two ways carry either route's host; the thread keeps one record.
    const otherKey = directHosts && otherRouteKey(row, directHosts)
    let otherRoute = otherKey && !liveKeys?.has(otherKey) ? lookup(otherKey) : undefined
    let provisional =
      hasHistory && row.provider
        ? JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.pane])
        : row.key
    // The first provider report can coincide with switching between direct and relayed WSL.
    if (
      directHosts &&
      otherKey &&
      !liveKeys?.has(otherKey) &&
      !otherRoute?.pendingClose &&
      !pendingSaves.has(otherKey) &&
      provisional !== row.key
    ) {
      const otherPane = otherRouteKey({ key: provisional, host: row.host }, directHosts)
      const candidate = otherPane && !liveKeys?.has(otherPane) ? lookup(otherPane) : undefined
      if (
        candidate &&
        !candidate.pendingClose &&
        !candidate.deleted &&
        (!candidate.provider || candidate.provider === row.provider) &&
        sameThreadTurn(row, candidate) &&
        (!otherRoute || (row.turn && row.turn > (otherRoute.turn || otherRoute.at)))
      ) {
        if (otherRoute) {
          visible.add(otherRoute.key)
          removed.push(otherRoute.key)
        }
        otherRoute = candidate
      }
    }
    const cached = old && keepOpenThreads ? stableRows.get(thread) : undefined
    // Only settled records without a pending migration can skip reconciliation.
    if (
      cached &&
      cached.row === row &&
      cached.record === old &&
      !otherRoute &&
      (cached.provisional === row.key || !lookup(cached.provisional)) &&
      (!cached.launchKey || !lookup(cached.launchKey)) &&
      !settledStops.includes(row.key)
    ) {
      addRecord(row.pane, old, cached.shown)
      continue
    }
    if (row.pane === `launch-${thread.tab.id}`) {
      addRecord(row.pane, old ?? row, thread, false)
      continue
    }
    let prior = provisional === row.key ? old : lookup(provisional)
    if (otherRoute && !otherRoute.pendingClose && (provisional === row.key || !prior)) {
      provisional = otherRoute.key
      prior = otherRoute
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
        const pending = mergeThread(
          incoming,
          prior,
          undefined,
          mergeTime,
          !!thread.tab.customTitle,
          thread.standInTitle
        )
        if (pending !== prior) {
          updates.set(provisional, pending)
        }
        addRecord(row.pane, pending, thread)
        continue
      }
      removed.push(provisional)
    }
    let record = mergeThread(
      row,
      old,
      prior,
      mergeTime,
      !!thread.tab.customTitle,
      thread.standInTitle,
      settledStops.includes(row.key)
    )
    if (record.snoozedUntil !== undefined) {
      record = forgetAnsweredChildren(record, thread)
    }
    launchKey = undefined
    const launch = hasHistory ? pendingLaunchForPane(row, thread.tab, lookupLaunch) : undefined
    if (launch && !record.pendingClose) {
      visible.add(launch.key)
      removed.push(launch.key)
      record = { ...record, pendingClose: launch.pendingClose }
    }
    if (record !== old) {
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
      stableRows.set(thread, { row, record, provisional, launchKey, shown })
    }
  }
  return {
    records,
    snoozed,
    hasWoke,
    listed: (key: string) => records.has(key) || unrecorded.has(key),
    visible,
    updates,
    removed,
    threads,
    doneThreads
  }
}
