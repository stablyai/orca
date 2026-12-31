import { readHistory, saveChanges, type SavedThread } from './thread-record'
import { hasNewMessage, snoozeAfterMessage } from './snooze/snooze-history'
import { webSnoozeKey, webSnoozeRecord } from './snooze/web-snoozes'

function advancedTurn(latest: SavedThread, record: SavedThread): boolean {
  return latest.completionAt === undefined && (latest.turn ?? 0) > (record.turn || record.at)
}

export function sameChoice(latest: SavedThread, row: SavedThread, record: SavedThread): boolean {
  // A late turn clock or autonomous work can keep the same uncommitted snooze.
  if (row.snoozeChangedAt !== undefined && row.snoozeChangedAt !== record.snoozeChangedAt) {
    return latest.snoozeChangedAt === row.snoozeChangedAt && !hasNewMessage(latest, row)
  }
  // A newer turn can clear an optimistic Done while its failed write still owns the snooze.
  if (
    row.done &&
    record.snoozedUntil &&
    latest.snoozeChangedAt === undefined &&
    advancedTurn(latest, record)
  ) {
    return true
  }
  return (
    latest.completionAt === row.completionAt &&
    latest.done === row.done &&
    latest.reopenedAt === row.reopenedAt &&
    latest.snoozeChangedAt === row.snoozeChangedAt &&
    latest.wokeAt === row.wokeAt
  )
}

export function restoreCompletion(latest: SavedThread, record: SavedThread): SavedThread {
  const snooze = snoozeAfterMessage(record, latest)
  if (advancedTurn(latest, record)) {
    return { ...latest, ...snooze }
  }
  return {
    ...latest,
    ...snooze,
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

export function writerForProfile(profile: string, snoozesOnly = false) {
  const writer = writers.get(profile) ?? createHistoryWriter(profile, snoozesOnly)
  writers.set(profile, writer)
  return writer
}

function createHistoryWriter(profile: string, snoozesOnly: boolean) {
  const storedSnoozes = snoozesOnly ? new Set<string>() : null
  const pending = new Map<string, SavedThread | null>()
  const choices = new Map<string, SavedThread>()
  const retryListeners = new Set<() => void>()
  let retry = false
  function setRetry(value: boolean): void {
    if (retry !== value) {
      retry = value
      retryListeners.forEach((listener) => listener())
    }
  }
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
      if (storedSnoozes) {
        // Keep browser history ephemeral, including message-derived titles and local paths.
        if (row?.snoozedUntil && !row.deleted) {
          rows.push(webSnoozeRecord(row))
        } else if (storedSnoozes.size) {
          const storedKey = storedSnoozes.has(key) ? key : webSnoozeKey(key)
          if (storedSnoozes.has(storedKey)) {
            removed.push(storedKey)
          }
        }
      } else if (row) {
        rows.push(row)
      } else {
        removed.push(key)
      }
    }
    if (rows.length || removed.length) {
      await saveChanges(profile, rows, removed)
      if (storedSnoozes) {
        for (const key of removed) {
          storedSnoozes.delete(key)
        }
        for (const row of rows) {
          storedSnoozes.add(row.key)
        }
      }
    }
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
    tail = queued.then(
      () => setRetry(false),
      (error) => {
        setRetry(true)
        console.warn('Could not save thread history', error)
      }
    )
    return queued
  }
  return {
    flush,
    needsRetry: () => retry,
    subscribeRetry(listener: () => void) {
      retryListeners.add(listener)
      return () => {
        retryListeners.delete(listener)
      }
    },
    async load() {
      await tail
      const rows = new Map((await readHistory(profile)).map((row) => [row.key, row]))
      if (storedSnoozes) {
        storedSnoozes.clear()
        for (const key of rows.keys()) {
          storedSnoozes.add(key)
        }
      }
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
        if (choices.get(row.key) !== row || (latest && !sameChoice(latest, row, record))) {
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
