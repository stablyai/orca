import { saveChanges, type SavedThread } from './thread-record'

export function restoreCompletion(latest: SavedThread, record: SavedThread): SavedThread {
  return { ...latest, done: record.done, archived: record.archived, reopenedAt: record.reopenedAt }
}

export function createHistoryWriter(profile: string | null | undefined) {
  const pending = new Map<string, SavedThread | null>()
  const choices = new Map<string, SavedThread>()
  let tail = Promise.resolve()
  async function commit() {
    if (!profile || !pending.size) {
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
    const result = tail.then(commit)
    tail = result.catch(() => {})
    return result
  }
  return {
    flush,
    write(rows: SavedThread[], removed: string[]) {
      for (const key of removed) {
        pending.set(key, null)
      }
      for (const row of rows) {
        pending.set(row.key, row)
      }
      return flush()
    },
    async choose(row: SavedThread, record: SavedThread) {
      choices.set(row.key, row)
      pending.set(row.key, row)
      try {
        await flush()
      } catch (error) {
        const latest = pending.get(row.key)
        if (choices.get(row.key) !== row || !latest || latest.turn !== row.turn) {
          return
        }
        pending.set(row.key, restoreCompletion(latest, record))
        throw error
      } finally {
        if (choices.get(row.key) === row) {
          choices.delete(row.key)
        }
      }
    }
  }
}
