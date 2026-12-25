import { readHistory, saveChanges, type SavedThread } from './thread-record'
import { useAppStore } from '@/store'
import { sendTabChangeToLayoutOwner } from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'

export function restoreCompletion(latest: SavedThread, record: SavedThread): SavedThread {
  return {
    ...latest,
    completionAt: record.completionAt,
    done: record.done,
    archived: record.archived,
    reopenedAt: record.reopenedAt
  }
}

export function rollbackReplacement(
  rows: ReadonlyMap<string, SavedThread | null>,
  record: SavedThread,
  marker: SavedThread | null
): SavedThread | undefined {
  if ((rows.get(record.key) ?? null) === marker) {
    return record
  }
  // A title or identity change can carry the uncommitted stop onto another snapshot.
  const stop = marker?.pendingClose
  if (stop && !record.pendingClose) {
    for (const row of rows.values()) {
      if (row?.pendingClose === stop) {
        return { ...row, pendingClose: undefined }
      }
    }
  }
  return undefined
}

const writers = new Map<string, ReturnType<typeof createHistoryWriter>>()

export function writerForProfile(profile: string) {
  const writer = writers.get(profile) ?? createHistoryWriter(profile)
  writers.set(profile, writer)
  return writer
}

function createHistoryWriter(profile: string) {
  const pending = new Map<string, SavedThread | null>()
  const choices = new Map<string, SavedThread>()
  let tail = Promise.resolve()
  let queued: Promise<void> | undefined
  async function commit() {
    queued = undefined
    if (!pending.size) {
      return
    }
    const batch = new Map(pending)
    const rows: SavedThread[] = []
    const removed: string[] = []
    for (const [key, row] of batch) {
      if (row) {
        rows.push(row)
      } else {
        removed.push(key)
      }
    }
    await saveChanges(profile, rows, removed)
    for (const [key, row] of batch) {
      if (pending.get(key) === row) {
        pending.delete(key)
      }
    }
  }
  function flush() {
    if (!pending.size || queued) {
      return queued ?? tail
    }
    queued = tail.then(commit)
    tail = queued.catch((error) => console.warn('Could not save thread history', error))
    return queued
  }
  return {
    flush,
    async load() {
      await tail
      const rows = new Map((await readHistory(profile)).map((row) => [row.key, row]))
      for (const [key, row] of pending) {
        if (row) {
          rows.set(key, row)
        } else {
          rows.delete(key)
        }
      }
      return rows
    },
    write(rows: SavedThread[], removed: string[]) {
      for (const key of removed) {
        pending.set(key, null)
      }
      for (const row of rows) {
        pending.set(row.key, row)
      }
      return flush()
    },
    async replace(record: SavedThread, marker: SavedThread | null) {
      pending.set(record.key, marker)
      try {
        await flush()
      } catch (error) {
        const restored = rollbackReplacement(pending, record, marker)
        if (restored) {
          pending.set(restored.key, restored)
        }
        throw error
      }
    },
    async choose(row: SavedThread, record: SavedThread) {
      choices.set(row.key, row)
      pending.set(row.key, row)
      try {
        await flush()
      } catch (error) {
        const latest = pending.get(row.key)
        if (choices.get(row.key) !== row || (latest && latest.turn !== row.turn)) {
          return
        }
        if (latest) {
          pending.set(row.key, restoreCompletion(latest, record))
        }
        throw error
      } finally {
        if (choices.get(row.key) === row) {
          choices.delete(row.key)
        }
      }
    }
  }
}

/** Tells its host of a reopened run, so another computer does not move it to Done again. */
export function keepReopenedRun(row: SavedThread) {
  const state = useAppStore.getState()
  const pane = row.chat ?? parsePaneKey(row.pane)?.leafId
  const tab = state.unifiedTabsByWorktree[row.workspace]?.find(
    ({ automationRun }) => automationRun?.pane === pane
  )
  if (!row.done && tab?.automationRun) {
    const change = (tabId: string) => ({ type: 'setTabProps', tabId, automationRun: null }) as const
    sendTabChangeToLayoutOwner(state, tab, change, () => {})
  }
}
