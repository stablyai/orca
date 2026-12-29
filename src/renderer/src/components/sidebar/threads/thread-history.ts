import { ClosedChoices, noClosedChoices, memoizeOpenProjection } from './snooze/closed-choices'
import { syncPhoneSnooze } from './snooze/thread-notification-sync'
import { registerThreadChats } from '@/lib/workspace/tabs/close/listed-thread-chats'
import { useThreadSnapshots } from './use-thread-snapshots'
import { useClosedThreads } from './use-closed-threads'
import { restoreCompletion, rollbackReplacement, sameChoice } from './thread-history-writer'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction
} from 'react'
import { useShallow } from '@/store/shallow'
import { useNow } from '@/lib/window-activity/use-now'
import {
  providerThreadKey,
  migrateThreadKeys,
  nextSnoozeRevision,
  snoozeOf,
  type DirectHosts,
  type SavedThread,
  type SidebarThread,
  type WorkerRequests,
  type SnoozeFields
} from './thread-record'
export type { SavedThread, SidebarThread } from './thread-record'
import { projectOpenThreads, type StableRow } from './open-thread-records'
import { useSettledChatStops } from './use-settled-chat-stops'
import { useActiveThreadRecords } from './use-active-thread-records'
import { combinedRows, updateChoices, useProfileHistory } from './use-profile-history'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

const noRetry = () => false
const noWriter = () => () => {}
const empty = new Map<string, SavedThread>()

/** Holds the thread while its choice is saved, and takes the choice back if that fails. */
async function saveChoice(
  write: () => Promise<void>,
  rollBack: () => void,
  key: string,
  setSaving: Dispatch<SetStateAction<ReadonlySet<string>>>
): Promise<void> {
  setSaving((keys) => new Set(keys).add(key))
  try {
    await write()
  } catch (error) {
    rollBack()
    throw error
  } finally {
    setSaving((keys) => {
      const remaining = new Set(keys)
      remaining.delete(key)
      return remaining
    })
  }
}

export function useThreadHistory(
  live: SidebarThread[],
  store: ActivityThreadSnapshot['storeData'],
  isBot: (worktree: Worktree) => boolean,
  workerThreads: AgentPaneThread[],
  keepOpenThreads = false,
  directHosts?: DirectHosts
) {
  const { profile, persistent, history, setHistory, ready, writer } = useProfileHistory(live, store)
  const { active, excluded, workers } = useActiveThreadRecords(live, workerThreads, keepOpenThreads)
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set())
  const base = history.profile === profile ? history.rows : empty
  const recent = history.profile === profile ? (history.live ?? empty) : empty
  const closedWakes = (history.profile === profile && history.closedWakes) || noClosedChoices
  const retry = useSyncExternalStore(
    writer?.subscribeRetry ?? noWriter,
    writer?.needsRetry ?? noRetry
  )
  const now = useNow(60000, retry || (!keepOpenThreads && live.length > 0))
  // Only saves that block a key migration can change the migrated history.
  const migrationHolds = useShallow((keys: Set<string>) => keys)(
    useMemo(() => {
      const held = new Set<string>()
      for (const key of saving) {
        const row = base.get(key)
        if (row?.provider && key !== providerThreadKey(row)) {
          held.add(key)
        }
      }
      return held
    }, [base, saving])
  )
  const migrated = useMemo(() => migrateThreadKeys(base, migrationHolds), [base, migrationHolds])
  const { snapshots, departing, archivedRows } = useThreadSnapshots(
    active,
    migrated.rows,
    recent,
    directHosts
  )
  const settledStops = useSettledChatStops(migrated.pendingChats, recent, store.structuredTabs)
  // Unified open panes never expire. A new turn carries its own timestamp.
  const expiryTick = keepOpenThreads ? null : now
  const [stableRows] = useState(() => new WeakMap<SidebarThread, StableRow>())
  const selectOpened = useMemo(
    () =>
      memoizeOpenProjection((choices, pendingSaves) =>
        projectOpenThreads(
          {
            migrated,
            snapshots,
            recent,
            structuredTabs: store.structuredTabs,
            settledStops,
            expiryTick,
            stableRows,
            keepOpenThreads,
            directHosts
          },
          choices,
          pendingSaves
        )
      ),
    [
      migrated,
      snapshots,
      recent,
      store.structuredTabs,
      settledStops,
      expiryTick,
      stableRows,
      keepOpenThreads,
      directHosts
    ]
  )
  const opened = selectOpened(closedWakes, saving)
  useLayoutEffect(
    () => registerThreadChats({ profile, records: opened.records }),
    [profile, opened.records]
  )
  const doneThreads = useShallow((rows: SidebarThread[]) => rows)(opened.doneThreads)
  // A reopened pane may have superseded its closed choice before leaving again.
  const closedChoices = useMemo(() => {
    if (!departing.size || closedWakes === noClosedChoices) {
      return closedWakes
    }
    const newer = [...departing.values()].filter((row) => closedWakes.get(row.key))
    return newer.length ? new ClosedChoices(closedWakes, newer) : closedWakes
  }, [closedWakes, departing])
  const closed = useClosedThreads(
    archivedRows,
    closedChoices,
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
      updates.some((row) => row.provider && row.key !== providerThreadKey(row))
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
    if (record.snoozedUntil && (!marker || marker.deleted)) {
      syncPhoneSnooze(profile, record, false, directHosts)
    }
  }
  const writable = !persistent || !!writer
  const canEdit = (key: string) => writable && !saving.has(key)
  async function choose(
    paneKey: string,
    choice: (record: SavedThread) => Partial<SavedThread>,
    incremental = false
  ) {
    const record = records.get(paneKey)
    if (!ready || !record || !canEdit(record.key)) {
      return
    }
    const row = { ...record, ...choice(record) }
    const visible = incremental ? opened.visible : undefined
    setHistory((previous) => updateChoices(previous, profile, [row], visible))
    const rollBack = () =>
      setHistory((previous) => {
        const latest =
          previous.live?.get(row.key) ??
          previous.closedWakes?.get(row.key) ??
          previous.rows.get(row.key)
        if (previous.profile !== profile || !latest || !sameChoice(latest, row, record)) {
          return previous
        }
        // Roll back the base too, before releasing a pending provider-key migration.
        return updateChoices(previous, profile, [restoreCompletion(latest, record)])
      })
    if (writer) {
      await saveChoice(() => writer.choose(row, record), rollBack, row.key, setSaving)
    }
    if (record.snoozedUntil && !row.snoozedUntil) {
      // The pane may have disappeared while the wake was saving.
      syncPhoneSnooze(profile, record, false, directHosts)
    } else if (record.chat && paneKey === `history:${record.key}` && row.snoozedUntil) {
      syncPhoneSnooze(profile, row, true, directHosts)
    }
  }
  const completion = (record: SavedThread, done: boolean) => {
    const completionAt = Math.max(Date.now(), (record.completionAt ?? 0) + 1)
    return {
      archived: undefined,
      done,
      completionAt,
      reopenedAt: done ? undefined : completionAt
    }
  }
  const setDone = (paneKey: string, done: boolean) =>
    choose(paneKey, (record) => ({ ...completion(record, done), ...(done && snoozeOf()) }))
  const snoozeChoice = (record: SavedThread, snooze: SnoozeFields) => ({
    ...completion(record, false),
    ...snoozeOf(snooze),
    snoozeChangedAt: snooze.snoozeChangedAt ?? nextSnoozeRevision(record)
  })
  const setSnooze = (paneKey: string, snooze: SnoozeFields) =>
    choose(paneKey, (record) => snoozeChoice(record, snooze), true)
  const saveAutomatic = (changes: SavedThread[]) => {
    if (changes.length) {
      setHistory((previous) => updateChoices(previous, profile, changes, opened.visible))
      void writer?.write(changes, [])
    }
  }
  const wake = (
    due: ReadonlyMap<string, number>,
    learned: ReadonlyMap<string, readonly WorkerRequests[]>
  ) => {
    const changes: SavedThread[] = []
    for (const [paneKey, wokeAt] of due) {
      const record = records.get(paneKey)
      if (ready && record?.snoozedUntil !== undefined && canEdit(record.key)) {
        changes.push({ ...record, ...snoozeChoice(record, { wokeAt }) })
      }
    }
    for (const [paneKey, snoozedWorkers] of learned) {
      const record = records.get(paneKey)
      // A worker may answer and ask again while the initial choice is saving. Keep its revision for rollback.
      if (!due.has(paneKey) && ready && writable && record?.snoozedUntil !== undefined) {
        changes.push({ ...record, snoozedWorkers })
      }
    }
    saveAutomatic(changes)
  }
  const seeWoke = (paneKey: string) => {
    const record = records.get(paneKey)
    if (ready && record?.wokeAt !== undefined && !record.pendingClose && canEdit(record.key)) {
      saveAutomatic([{ ...record, wokeAt: undefined }])
    }
  }
  return {
    workers,
    openRecords: opened.records,
    snoozed: opened.snoozed,
    hasWoke: opened.hasWoke,
    listed: opened.listed,
    threads: opened.threads,
    doneThreads,
    closed,
    records,
    ready,
    saving,
    savedRows: base,
    savedRecord: (key: string) =>
      recent.get(key) ?? closedChoices.get(key) ?? migrated.rows.get(key),
    replace,
    canEdit,
    wake,
    setDone,
    setSnooze,
    seeWoke
  }
}
