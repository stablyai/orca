import { readHistory, saveChanges, type SavedThread } from './thread-record'

export function restoreCompletion(latest: SavedThread, record: SavedThread): SavedThread {
  return {
    ...latest,
    completionAt: record.completionAt,
    done: record.done,
    archived: record.archived,
    reopenedAt: record.reopenedAt
  }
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
  async function commit() {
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
    const result = tail.then(commit)
    tail = result.catch(() => {})
    return result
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
        if (pending.get(record.key) === marker) {
          pending.set(record.key, record)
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
