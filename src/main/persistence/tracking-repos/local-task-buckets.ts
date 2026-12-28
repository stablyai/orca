import { isPlainRecord } from '#shared/validation/plain-record'

/** One project's saved tasks. Rows stay as saved, so a row this build cannot read survives its writes. */
export type LocalTaskBucket = Record<string, unknown> & { tasks: readonly unknown[] }

export type LocalTaskBuckets = Readonly<Record<string, unknown>>

/** Throws instead of defaulting: an empty stand-in would overwrite the unreadable tasks on the next save. */
export function readLocalTaskBuckets(saved: unknown): LocalTaskBuckets {
  if (saved === undefined) {
    return {}
  }
  if (!isPlainRecord(saved)) {
    throw new Error('Saved local tasks could not be read')
  }
  return saved
}

export function readLocalTaskBucket(buckets: LocalTaskBuckets, projectId: string): LocalTaskBucket {
  if (!Object.hasOwn(buckets, projectId)) {
    return { tasks: [] }
  }
  const bucket = buckets[projectId]
  if (!isLocalTaskBucket(bucket)) {
    throw new Error('Saved local tasks for this project could not be read')
  }
  return bucket
}

export function isLocalTaskBucket(value: unknown): value is LocalTaskBucket {
  return isPlainRecord(value) && Array.isArray(value.tasks)
}

export function savedLocalTaskId(row: unknown): number | null {
  const id = isPlainRecord(row) ? row.id : undefined
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/** Never reuses an id: worktrees keep linking to deleted tasks by number. */
export function nextLocalTaskId(bucket: LocalTaskBucket): number {
  const { nextLocalTaskId: saved } = bucket
  const counter = typeof saved === 'number' && Number.isSafeInteger(saved) ? saved : 1
  return bucket.tasks.reduce<number>(
    (next, row) => Math.max(next, (savedLocalTaskId(row) ?? 0) + 1),
    Math.max(counter, 1)
  )
}
