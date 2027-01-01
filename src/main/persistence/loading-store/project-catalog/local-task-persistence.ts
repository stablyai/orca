import {
  buildLocalTaskUrl,
  isLocalTaskStatus,
  type LocalTask,
  type LocalTaskCreateInput,
  type LocalTaskPatch
} from '#shared/work-items/local-task'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  nextLocalTaskId,
  readLocalTaskBucket,
  readLocalTaskBuckets,
  savedLocalTaskId,
  type LocalTaskBucket
} from '../../tracking-repos/local-task-buckets'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

export class LocalTaskPersistence {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'state'>,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  listLocalTasks(projectId: string): LocalTask[] {
    return this.bucket(projectId).tasks.flatMap((row) => readLocalTask(projectId, row) ?? [])
  }

  createLocalTask(projectId: string, input: LocalTaskCreateInput): LocalTask {
    const bucket = this.bucket(projectId)
    const id = nextLocalTaskId(bucket)
    if (!Number.isSafeInteger(id)) {
      throw new Error('No local task ids are left for this project')
    }
    const now = Date.now()
    const row = {
      id,
      title: requireTitle(input.title),
      description: input.description?.trim() ?? '',
      status: 'todo' as const,
      createdAt: now,
      updatedAt: now
    }
    this.save(projectId, { ...bucket, tasks: [...bucket.tasks, row], nextLocalTaskId: id + 1 })
    return { ...row, url: buildLocalTaskUrl(projectId, id) }
  }

  updateLocalTask(projectId: string, id: number, patch: LocalTaskPatch): LocalTask | null {
    const bucket = this.bucket(projectId)
    const index = bucket.tasks.findIndex((row) => savedLocalTaskId(row) === id)
    const saved = bucket.tasks[index]
    if (!isPlainRecord(saved)) {
      return null
    }
    const row = {
      ...saved,
      ...(patch.title === undefined ? {} : { title: requireTitle(patch.title) }),
      ...(patch.description === undefined ? {} : { description: patch.description.trim() }),
      ...(patch.status === undefined ? {} : { status: patch.status }),
      updatedAt: Date.now()
    }
    const updated = readLocalTask(projectId, row)
    if (updated) {
      this.save(projectId, { ...bucket, tasks: bucket.tasks.with(index, row) })
    }
    return updated
  }

  deleteLocalTask(projectId: string, id: number): boolean {
    const bucket = this.bucket(projectId)
    const tasks = bucket.tasks.filter((row) => savedLocalTaskId(row) !== id)
    if (tasks.length === bucket.tasks.length) {
      return false
    }
    this.save(projectId, { ...bucket, tasks, nextLocalTaskId: nextLocalTaskId(bucket) })
    return true
  }

  private bucket(projectId: string): LocalTaskBucket {
    return readLocalTaskBucket(
      readLocalTaskBuckets(this.runtime.state.localTasksByProject),
      projectId
    )
  }

  private save(projectId: string, bucket: LocalTaskBucket): void {
    this.runtime.state.localTasksByProject = {
      ...readLocalTaskBuckets(this.runtime.state.localTasksByProject),
      [projectId]: bucket
    }
    this.scheduling.scheduleSave(['localTasksByProject'])
  }
}

function requireTitle(value: string): string {
  const title = value.trim()
  if (!title) {
    throw new Error('Local task title cannot be blank')
  }
  return title
}

/** Null for a row this build cannot show; the saved row is left alone. */
function readLocalTask(projectId: string, row: unknown): LocalTask | null {
  const id = savedLocalTaskId(row)
  if (id === null || !isPlainRecord(row)) {
    return null
  }
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (!title || !isLocalTaskStatus(row.status)) {
    return null
  }
  const createdAt = readTimestamp(row.createdAt) ?? 0
  return {
    id,
    url: buildLocalTaskUrl(projectId, id),
    title,
    description: typeof row.description === 'string' ? row.description : '',
    status: row.status,
    createdAt,
    updatedAt: readTimestamp(row.updatedAt) ?? createdAt
  }
}

function readTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}
