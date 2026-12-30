import { settledThreadKey } from './thread-keys'
import { ClosedChoices, noClosedChoices, memoizeOpenProjection } from './snooze/closed-choices'
import { noteWakeChosen, syncPhoneSnooze } from './snooze/thread-notification-sync'
import { registerThreadChats } from '@/lib/workspace/tabs/close/listed-thread-chats'
import { useTabsSentToOtherWindows } from '@/lib/workspace/tab-moves/tabs-sent-to-other-windows'
import { useThreadSnapshots } from './use-thread-snapshots'
import { useClosedThreads } from './use-closed-threads'
import { useAutoDoneClosedThreads } from './auto-done-closed-threads'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNow } from '@/lib/window-activity/use-now'
import {
  matchesDoneChoice,
  otherRouteKey,
  migrateThreadKeys,
  type DirectHosts,
  type SavedThread,
  type SidebarThread,
  type WorkerRequests
} from './thread-record'
import {
  nextSnoozeRevision,
  snoozeAfterMessage,
  snoozeOf,
  type SnoozeFields
} from './snooze/snooze-history'
export type { SavedThread, SidebarThread } from './thread-record'
import { projectOpenThreads, type StableRow } from './open-thread-records'
import { findChatTab, useSettledChatStops } from './use-settled-chat-stops'
import { useActiveThreadRecords } from './use-active-thread-records'
import { combinedRows, updateChoices, useProfileHistory } from './use-profile-history'
import type { Worktree } from '#shared/worktree/types'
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
  const state = useProfileHistory(live, store)
  const { profile, persistent, history, setHistory, ready, writer } = state
  const { saving, replacing, replace, choose } = useHistoryWrites(state, directHosts)
  const { active, excluded, workers } = useActiveThreadRecords(live, workerThreads, keepOpenThreads)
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
        if (row && (row.boundPane || key !== settledThreadKey(row))) {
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
  const sentTabs = useTabsSentToOtherWindows()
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
            sentTabs,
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
      sentTabs,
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
  const autoDoneOnTabClose = useAppStoreKey(
    'settings',
    (settings) => settings?.threadAutoDoneOnTabClose === true
  )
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
      updates.some((row) => row.boundPane || row.key !== settledThreadKey(row))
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
  const writable = !persistent || !!writer
  const canEdit = (key: string) => writable && !saving.has(key)
  const completion = (record: SavedThread, done: boolean) => {
    const completionAt = nextSnoozeRevision(record)
    return {
      archived: undefined,
      done,
      completionAt,
      reopenedAt: done ? undefined : completionAt
    }
  }
  async function setDone(paneKey: string, done: boolean) {
    const record = records.get(paneKey)
    if (record && canEdit(record.key)) {
      return choose(record, { ...completion(record, done), ...(done && snoozeOf()) })
    }
    return undefined
  }
  useAutoDoneClosedThreads({
    enabled: autoDoneOnTabClose,
    opened,
    closedRecords: closed.records,
    store,
    sentTabs,
    ready,
    saving,
    moveToDone: async (record) => (await setDone(`history:${record.key}`, true)) !== undefined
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
          : (closed.records.get(`history:${key}`) ??
            recent.get(key) ??
            closedChoices.get(key) ??
            migrated.rows.get(key))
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
  async function undoDone(choice: SavedThread, before: SavedThread, undoneAt: number) {
    const row = currentChoice(choice, before)
    if (!row) {
      return
    }
    if (before.snoozedUntil !== undefined && before.snoozedUntil > undoneAt) {
      const restored = snoozeChoice(row, snoozeAfterMessage(before, row))
      return choose(row, restored, undefined, !opened.records.has(row.boundPane ?? row.pane))
    }
    return choose(row, completion(row, false))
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
  const snoozeChoice = (record: SavedThread, snooze: SnoozeFields) => {
    const change = completion(record, false)
    const own = { ...snooze, snoozeChangedAt: change.completionAt, snoozeFromHost: undefined }
    return { ...change, ...snoozeOf(own) }
  }
  async function setSnooze(paneKey: string, snooze: SnoozeFields) {
    const record = records.get(paneKey)
    if (record && canEdit(record.key)) {
      return choose(
        record,
        snoozeChoice(record, snooze),
        record.tabOnly ? undefined : opened.visible,
        paneKey === `history:${record.key}`
      )
    }
    return undefined
  }
  const saveAutomatic = (changes: SavedThread[]) => {
    if (changes.length) {
      // The lighter path only overlays choices: the closed list itself must learn of a delete, its end or a newer turn.
      const isHeavy = (row: SavedThread) => {
        const saved = base.get(row.key)
        return (
          row.tabOnly ||
          row.boundPane ||
          row.deleted ||
          saved?.deleted ||
          (!opened.records.has(row.pane) && saved?.turn !== row.turn)
        )
      }
      const visible = changes.some(isHeavy) ? undefined : opened.visible
      setHistory((previous) => updateChoices(previous, profile, changes, visible))
      void writer?.write(changes, [])
    }
  }
  /** What was chosen on another device. */
  const applyShared = (changes: SavedThread[]) => {
    if (ready && writable) {
      // A snooze taken from there has no completion time to show that someone wants to keep the chat.
      saveAutomatic(changes.map((row) => (row.unused ? { ...row, unused: undefined } : row)))
    }
  }
  const savedRecord = (key: string) =>
    opened.sent.get(key) ?? recent.get(key) ?? closedChoices.get(key) ?? migrated.rows.get(key)
  const wake = (
    due: ReadonlyMap<string, number>,
    learned: ReadonlyMap<string, readonly WorkerRequests[]>
  ) => {
    const changes: SavedThread[] = []
    for (const [paneKey, wokeAt] of due) {
      const closedKey = paneKey.startsWith('history:')
        ? paneKey.slice('history:'.length)
        : undefined
      const record = records.get(paneKey) ?? (closedKey ? savedRecord(closedKey) : undefined)
      if (ready && record?.snoozedUntil !== undefined && canEdit(record.key)) {
        // Nobody chose this, so it leaves when they last did: a Done from elsewhere since then stands.
        changes.push({
          ...record,
          ...snoozeOf({ wokeAt, snoozeChangedAt: nextSnoozeRevision(record) }),
          archived: undefined,
          done: false,
          reopenedAt: Date.now()
        })
        if (closedKey && wokeAt < record.snoozedUntil) {
          syncPhoneSnooze(profile, record, false, directHosts)
        }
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
    terminals: opened.terminals,
    doneThreads,
    closed,
    records,
    ready,
    saving,
    replacing,
    savedRows: base,
    savedRecord,
    applyShared,
    replace,
    canEdit,
    wake,
    setDone,
    currentChoice,
    undoDone,
    reopened,
    setSnooze,
    seeWoke
  }
}

function useHistoryWrites(
  { profile, persistent, ready, writer, setHistory }: ReturnType<typeof useProfileHistory>,
  directHosts?: DirectHosts
) {
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set())
  const [replacing, setReplacing] = useState<ReadonlySet<string>>(() => new Set())
  async function replace(record: SavedThread, marker: SavedThread | null) {
    const wakes = record.snoozedUntil && (!marker || marker.deleted)
    const forgetWake = wakes ? noteWakeChosen(record, directHosts) : undefined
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
    const rollBack = () => {
      forgetWake?.()
      setHistory((previous) => {
        if (previous.profile !== profile) {
          return previous
        }
        const rows = combinedRows(previous)
        const restored = rollbackReplacement(rows, record, marker)
        return restored ? { profile, rows: rows.set(restored.key, restored) } : previous
      })
    }
    if (writer) {
      const write = () => writer.replace(record, marker)
      await saveChoice(write, rollBack, record.key, setReplacing)
    }
    if (wakes) {
      syncPhoneSnooze(profile, record, false, directHosts)
    }
  }
  async function choose(
    record: SavedThread,
    change: Partial<SavedThread>,
    visible?: ReadonlySet<string>,
    closed = false
  ) {
    if (!ready || record.pendingClose || (persistent && !writer)) {
      return
    }
    const row = { ...record, ...change }
    const wakes = record.snoozedUntil && !row.snoozedUntil
    const forgetWake = wakes ? noteWakeChosen(record, directHosts) : undefined
    setHistory((previous) => updateChoices(previous, profile, [row], visible))
    const rollBack = () => {
      forgetWake?.()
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
    }
    if (writer) {
      await saveChoice(() => writer.choose(row, record), rollBack, row.key, setSaving)
    }
    if (wakes) {
      // The pane may have disappeared while the wake was saving.
      syncPhoneSnooze(profile, record, false, directHosts)
    } else if (record.chat && closed && row.snoozedUntil) {
      syncPhoneSnooze(profile, row, true, directHosts)
    }
    return row
  }
  return { saving, replacing, replace, choose }
}
