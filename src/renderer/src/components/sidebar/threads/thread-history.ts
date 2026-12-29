import { registerThreadChats } from '@/lib/workspace/tabs/close/listed-thread-chats'
import { useThreadSnapshots } from './use-thread-snapshots'
import { useClosedThreads } from './use-closed-threads'
import { restoreCompletion, rollbackReplacement } from './thread-history-writer'
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { shallow, useShallow } from '@/store/shallow'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useNow } from '@/lib/window-activity/use-now'
import {
  completedPaneForReopen,
  launchForPane,
  transferTabChoice,
  migrateThreadKeys,
  matchesDoneChoice,
  mergeThread,
  movedRecordLookup,
  sentRecords,
  otherRouteKey,
  tabRecord,
  type DirectHosts,
  type SavedThread,
  type SidebarThread
} from './thread-record'
export type { SavedThread, SidebarThread } from './thread-record'
import { findChatTab, useSettledChatStops } from './use-settled-chat-stops'
import { useActiveThreadRecords } from './use-active-thread-records'
import { useProfileHistory } from './use-profile-history'
import { useTabsSentToOtherWindows } from '@/lib/workspace/tab-moves/tabs-sent-to-other-windows'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

type History = ReturnType<typeof useProfileHistory>['history']
function combinedRows(history: History) {
  const rows = new Map(history.rows)
  history.live?.forEach((row, key) => rows.set(key, row))
  return rows
}

const noRetry = () => false
const noWriter = () => () => {}
const empty = new Map<string, SavedThread>()

export function useThreadHistory(
  live: SidebarThread[],
  store: ActivityThreadSnapshot['storeData'],
  isBot: (worktree: Worktree) => boolean,
  workerThreads: AgentPaneThread[],
  keepOpenThreads = false,
  directHosts?: DirectHosts
) {
  const state = useProfileHistory()
  const { profile, persistent, history, setHistory, ready, writer } = state
  const { saving, replace, choose } = useHistoryWrites(state)
  const { active, excluded, workers } = useActiveThreadRecords(live, workerThreads, keepOpenThreads)
  const base = history.profile === profile ? history.rows : empty
  const recent = history.profile === profile ? (history.live ?? empty) : empty
  const retry = useSyncExternalStore(
    writer?.subscribeRetry ?? noWriter,
    writer?.needsRetry ?? noRetry
  )
  const now = useNow(60000, retry || (!keepOpenThreads && live.length > 0))
  const migrated = useMemo(() => migrateThreadKeys(base, saving), [base, saving])
  const { snapshots, departing, archivedRows } = useThreadSnapshots(active, migrated.rows, recent)
  const settledStops = useSettledChatStops(migrated.pendingChats, recent, store.structuredTabs)
  const sentTabs = useTabsSentToOtherWindows()
  // Unified open panes never expire. A new turn carries its own timestamp.
  const expiryTick = keepOpenThreads ? null : now
  const [stableRows] = useState(
    () =>
      new WeakMap<
        SidebarThread,
        {
          row: SavedThread
          record: SavedThread
          provisional: string
          shown: SidebarThread
        }
      >()
  )
  // oxlint-disable-next-line complexity -- one pass that settles each open pane against its saved, moved or deleted record.
  const opened = useMemo(() => {
    const lookup = (key: string) => recent.get(key) ?? migrated.rows.get(key)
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
      const otherRoute = otherKey && !liveKeys?.has(otherKey) ? lookup(otherKey) : undefined
      const moved = hasHistory && !old && !otherRoute ? movedRecord(row) : undefined
      visible.add(moved?.key ?? row.key)
      if (row.tabOnly) {
        const held = moved && saving.has(moved.key)
        const own = held ? moved : moved && { ...moved, key: row.key, workspace: row.workspace }
        if (moved && own && !held) {
          updates.set(own.key, own)
          removed.push(moved.key)
        }
        const record = tabRecord(row, old ?? otherRoute ?? own)
        if (!record) {
          visible.delete(row.key)
          continue
        }
        records.set(thread.paneKey, record)
        const list = record.done ? doneThreads : thread.plainTerminal ? terminals : threads
        list.push(thread)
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
        records.set(row.pane, old)
        const list = old.done ? doneThreads : threads
        list.push(cached.shown)
        continue
      }
      let provisional =
        hasHistory && row.provider
          ? JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.pane])
          : row.key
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
          ? !!findChatTab(row, store.structuredTabs)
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
        if (saving.has(provisional)) {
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
          records.set(row.pane, pending)
          const list = pending.done ? doneThreads : threads
          list.push(thread)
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
      if (launch && !record.pendingClose) {
        visible.add(launch.key)
        record = transferTabChoice(record, launch, saving.has(launch.key))
        if (shallow(record, launch)) {
          record = launch
        } else {
          removed.push(launch.key)
        }
      }
      if (record !== old && record !== launch) {
        updates.set(record.key, record)
      }
      records.set(row.pane, record)
      const list = record.done ? doneThreads : threads
      const shown =
        record.at === thread.latestTimestamp && record.title === thread.paneTitle
          ? thread
          : {
              ...thread,
              latestTimestamp: record.at,
              paneTitle: record.title,
              ...(record.title !== thread.paneTitle && { untitledChat: false })
            }
      list.push(shown)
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
    for (const [key, sent] of sentRecords(migrated.rows, recent, sentTabs)) {
      if (!visible.has(key) && !saving.has(key)) {
        updates.set(sent.key, sent)
        removed.push(key)
      }
    }
    // A pane can close mid-write. Only its pending choice belongs in the closed list.
    migrated.heldKeys.forEach((key) => visible.add(key))
    return {
      records,
      listed: (key: string) => records.has(key) || unrecorded.has(key),
      visible,
      updates,
      removed,
      threads,
      terminals,
      doneThreads
    }
  }, [
    migrated,
    snapshots,
    recent,
    store.structuredTabs,
    settledStops,
    expiryTick,
    saving,
    sentTabs,
    stableRows,
    keepOpenThreads,
    directHosts
  ])
  useLayoutEffect(
    () => registerThreadChats({ profile, records: opened.records }),
    [profile, opened.records]
  )
  const doneThreads = useShallow((rows: SidebarThread[]) => rows)(opened.doneThreads)
  const closed = useClosedThreads(
    archivedRows,
    opened.visible,
    excluded,
    store,
    isBot,
    keepOpenThreads
  )
  const records = {
    get: (key: string) => opened.records.get(key) ?? closed.records.get(key),
    // Merges preserve the pending object even when both the pane and history key change.
    pending: (stop: NonNullable<SavedThread['pendingClose']>) => {
      for (const rows of [opened.records, closed.records]) {
        for (const row of rows.values()) {
          if (row.pendingClose === stop) {
            return row
          }
        }
      }
      return undefined
    }
  }
  useEffect(() => {
    void writer?.flush()
  }, [writer, now])
  useEffect(() => {
    const changes = new Map(opened.updates)
    for (const key of closed.removed) {
      changes.delete(key)
    }
    const updates = [...changes.values(), ...closed.updates]
    const removed = [...opened.removed, ...closed.removed]
    if (!ready || (!updates.length && !removed.length && !departing.size)) {
      return
    }
    const compact =
      departing.size ||
      removed.length ||
      closed.updates.length ||
      migrated.updates.size ||
      updates.some(
        (row) =>
          row.provider &&
          row.key !== JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.provider])
      )
    setHistory((previous) => {
      if (!compact && previous.profile === profile) {
        const live = new Map(previous.live)
        for (const row of updates) {
          live.set(row.key, row)
        }
        return { ...previous, live }
      }
      const rows =
        previous.profile === profile ? combinedRows(previous) : new Map<string, SavedThread>()
      for (const key of removed) {
        rows.delete(key)
      }
      for (const row of updates) {
        rows.set(row.key, row)
      }
      return { profile, rows }
    })
    void writer?.write(updates, removed)
  }, [opened, closed, departing, migrated, profile, writer, ready, setHistory])
  async function setDone(paneKey: string, done: boolean) {
    const record = records.get(paneKey)
    if (record && !saving.has(record.key)) {
      return choose(record, done)
    }
    return undefined
  }
  const clearDoneAfterOpen = useLatestHandler((expected: SavedThread) => {
    const paneKey = completedPaneForReopen(expected, opened.records, closed.records)
    return paneKey ? setDone(paneKey, false) : Promise.resolve()
  })
  function currentChoice(choice: SavedThread, before: SavedThread) {
    // An in-memory write can resolve before React has published the new snapshot.
    const open = opened.records.get(choice.boundPane ?? choice.pane)
    if (open === before || closed.records.get(`history:${choice.key}`) === before) {
      return choice
    }
    // Folding the sidebar can remove a live terminal from both lists while Undo is visible.
    const other = directHosts && otherRouteKey(choice, directHosts)
    if (open && matchesDoneChoice(open, choice, other)) {
      return open
    }
    for (const key of [choice.key, other]) {
      if (!key) {
        continue
      }
      const row =
        open?.key === key
          ? open
          : (closed.records.get(`history:${key}`) ?? recent.get(key) ?? migrated.rows.get(key))
      if (row) {
        return matchesDoneChoice(row, choice, other) ? row : undefined
      }
    }
    if ((!choice.tabOnly || choice.boundPane) && !choice.chat && !choice.provider) {
      // A provisional pane may have both acquired its provider ID and closed since Done.
      for (const row of combinedRows(history).values()) {
        if (matchesDoneChoice(row, choice, other)) {
          return row
        }
      }
    }
    return undefined
  }
  async function undoDone(choice: SavedThread, before: SavedThread) {
    const row = currentChoice(choice, before)
    return row && choose(row, false)
  }
  function reopened(row: SavedThread) {
    if (row.chat) {
      return !!findChatTab(row, store.structuredTabs)
    }
    const other = directHosts && otherRouteKey(row, directHosts)
    for (const active of opened.records.values()) {
      if (active.pane !== row.pane && (active.key === row.key || active.key === other)) {
        return true
      }
    }
    return false
  }
  return {
    workers,
    openRecords: opened.records,
    listed: opened.listed,
    threads: opened.threads,
    terminals: opened.terminals,
    doneThreads,
    closed,
    records,
    ready,
    replace,
    canEdit: (key: string) => (!persistent || !!writer) && !saving.has(key),
    clearDoneAfterOpen,
    setDone,
    currentChoice,
    undoDone,
    reopened
  }
}

function useHistoryWrites({
  profile,
  persistent,
  ready,
  writer,
  setHistory
}: ReturnType<typeof useProfileHistory>) {
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set())
  async function replace(record: SavedThread, marker: SavedThread | null) {
    setHistory((previous) => {
      if (previous.profile !== profile) {
        return previous
      }
      const rows = combinedRows(previous)
      if (marker) {
        rows.set(record.key, marker)
      } else {
        rows.delete(record.key)
      }
      return { profile, rows }
    })
    if (writer) {
      try {
        await writer.replace(record, marker)
      } catch (error) {
        setHistory((previous) => {
          if (previous.profile !== profile) {
            return previous
          }
          const rows = combinedRows(previous)
          const restored = rollbackReplacement(rows, record, marker)
          return restored ? { profile, rows: rows.set(restored.key, restored) } : previous
        })
        throw error
      }
    }
  }
  async function choose(record: SavedThread, done: boolean) {
    if (!ready || record.pendingClose || (persistent && !writer)) {
      return
    }
    const completionAt = Math.max(Date.now(), (record.completionAt ?? 0) + 1)
    const row = {
      ...record,
      archived: undefined,
      done,
      completionAt,
      reopenedAt: done ? undefined : completionAt
    }
    setHistory((previous) => ({ profile, rows: combinedRows(previous).set(row.key, row) }))
    if (writer) {
      setSaving((keys) => new Set(keys).add(row.key))
      await writer
        .choose(row, record)
        .catch((error) => {
          setHistory((previous) => {
            const latest = previous.live?.get(row.key) ?? previous.rows.get(row.key)
            if (
              previous.profile !== profile ||
              !latest ||
              latest.completionAt !== row.completionAt ||
              latest.done !== row.done ||
              latest.reopenedAt !== row.reopenedAt
            ) {
              return previous
            }
            const restored = restoreCompletion(latest, record)
            return { profile, rows: combinedRows(previous).set(record.key, restored) }
          })
          throw error
        })
        .finally(() => {
          setSaving((keys) => {
            const remaining = new Set(keys)
            remaining.delete(row.key)
            return remaining
          })
        })
    }
    return row
  }
  return { saving, replace, choose }
}
