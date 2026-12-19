import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { ZodType } from 'zod'
import type { BotGroup } from '../../shared/bots/bot-group'
import {
  TaskGroupArchiveManifest,
  TASK_GROUP_ARCHIVE_SNAPSHOT_SCHEMA_VERSION,
  taskGroupCanonicalJson,
  type TaskGroupArchiveManifest as TaskGroupArchiveManifestType,
  type TaskGroupDelete,
  type TaskGroupDeleteResult,
  type TaskGroupExport,
  type TaskGroupExportPayload,
  type TaskGroupSnapshot
} from '../../shared/bots/task-group-api'
import {
  ensureLaunchTable,
  launchRow,
  requireTaskGroup,
  sha256Hex,
  sql,
  TaskGroupApiError
} from './task-group-api'
import type { BotGroupRuntime } from './bot-group-runtime'

const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_ARCHIVED_SNAPSHOT_BYTES = 1024 * 1024 * 1024

/** Complete stored state of one task group: record, binding and every post/turn in all rooms. */
export function exportTaskGroupSnapshot(
  groups: BotGroupRuntime,
  params: TaskGroupExport
): TaskGroupExportPayload {
  const group = requireTaskGroup(groups, params.groupId)
  const task = group.task!
  const snapshot: TaskGroupSnapshot = {
    schemaVersion: TASK_GROUP_ARCHIVE_SNAPSHOT_SCHEMA_VERSION,
    group,
    messages: groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)
  }
  const snapshotSha256 = sha256Hex(taskGroupCanonicalJson(snapshot))
  return {
    groupId: group.id,
    taskId: task.taskId,
    groupRevision: group.revision,
    exportedAt: new Date().toISOString(),
    snapshotSha256,
    snapshot
  }
}

async function readBoundedFile(path: string, maxBytes: number, label: string): Promise<Buffer> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    throw new TaskGroupApiError(
      `Cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new TaskGroupApiError(`${label} is empty or larger than ${maxBytes} bytes.`)
  }
  return bytes
}

function parseJsonFile<T>(bytes: Buffer, label: string, schema: ZodType<T>): T {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new TaskGroupApiError(`${label} is not valid JSON.`)
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new TaskGroupApiError(`${label} does not match its schema.`)
  }
  return parsed.data
}

function insideDirectory(base: string, candidate: string): boolean {
  const relation = relative(base, candidate)
  return relation !== '' && !relation.startsWith('..') && !isAbsolute(relation)
}

/** Verify `archiveManifestPath` describes a complete, current snapshot of this exact task group.
 *  The manifest's snapshot file is content-addressed; its digest must equal a fresh export now,
 *  so a post arriving after archive makes the archive stale and blocks deletion. */
export async function verifyTaskGroupArchive(
  groups: BotGroupRuntime,
  group: BotGroup,
  archiveManifestPath: string
): Promise<{
  manifest: TaskGroupArchiveManifestType
  manifestSha256: string
  manifestPath: string
}> {
  if (!group.task) {
    throw new TaskGroupApiError(`Group ${group.id} is not a task group.`)
  }
  const manifestPath = resolve(archiveManifestPath)
  const manifestBytes = await readBoundedFile(manifestPath, MAX_MANIFEST_BYTES, 'archive manifest')
  const manifest = parseJsonFile(manifestBytes, 'archive manifest', TaskGroupArchiveManifest)
  if (manifest.groupId !== group.id) {
    throw new TaskGroupApiError('Archive manifest names a different groupId.')
  }
  if (manifest.taskId !== group.task.taskId) {
    throw new TaskGroupApiError('Archive manifest names a different taskId.')
  }
  const base = dirname(manifestPath)
  const snapshotPath = resolve(base, manifest.snapshot.file)
  if (!insideDirectory(base, snapshotPath)) {
    throw new TaskGroupApiError('Archive snapshot file must stay beside its manifest.')
  }
  const snapshotBytes = await readBoundedFile(
    snapshotPath,
    MAX_ARCHIVED_SNAPSHOT_BYTES,
    'archive snapshot'
  )
  if (snapshotBytes.byteLength !== manifest.snapshot.bytes) {
    throw new TaskGroupApiError('Archive snapshot size does not match its manifest.')
  }
  if (sha256Hex(snapshotBytes) !== manifest.snapshot.sha256) {
    throw new TaskGroupApiError('Archive snapshot content does not match its manifest hash.')
  }
  let archived: unknown
  try {
    archived = JSON.parse(snapshotBytes.toString('utf8'))
  } catch {
    throw new TaskGroupApiError('Archive snapshot is not valid JSON.')
  }
  const candidate = archived as TaskGroupSnapshot | null
  if (
    typeof archived !== 'object' ||
    archived === null ||
    candidate?.schemaVersion !== TASK_GROUP_ARCHIVE_SNAPSHOT_SCHEMA_VERSION ||
    !candidate.group ||
    !Array.isArray(candidate.messages)
  ) {
    throw new TaskGroupApiError('Archive snapshot does not match its schema.')
  }
  if (candidate.group.id !== group.id || candidate.group.task?.taskId !== group.task.taskId) {
    throw new TaskGroupApiError('Archive snapshot is for a different task group.')
  }
  const current = exportTaskGroupSnapshot(groups, { groupId: group.id })
  if (current.snapshotSha256 !== manifest.snapshot.sha256) {
    throw new TaskGroupApiError(
      'Archive is stale: the group changed after this snapshot was exported. Export a fresh archive before deleting.'
    )
  }
  return { manifest, manifestSha256: sha256Hex(manifestBytes), manifestPath }
}

/** Delete only after verifying a current archive. The launch ledger keeps an `archived` tombstone. */
export async function deleteArchivedTaskGroup(
  groups: BotGroupRuntime,
  params: TaskGroupDelete
): Promise<TaskGroupDeleteResult> {
  ensureLaunchTable(groups)
  const manifestPath = resolve(params.archiveManifestPath)
  const manifestBytes = await readBoundedFile(manifestPath, MAX_MANIFEST_BYTES, 'archive manifest')
  const manifest = parseJsonFile(manifestBytes, 'archive manifest', TaskGroupArchiveManifest)
  if (manifest.groupId !== params.groupId) {
    throw new TaskGroupApiError('Archive manifest names a different groupId.')
  }
  const group = groups.store.listing().find((entry) => entry.id === params.groupId)
  if (!group) {
    const prior = launchRow(groups, manifest.taskId)
    if (prior?.state === 'archived' && prior.group_id === params.groupId) {
      return {
        deleted: true,
        alreadyDeleted: true,
        groupId: params.groupId,
        taskId: manifest.taskId,
        snapshotSha256: manifest.snapshot.sha256,
        archiveManifestPath: manifestPath
      }
    }
    throw new TaskGroupApiError(`No task group with id ${params.groupId}.`)
  }
  if (!group.task) {
    throw new TaskGroupApiError(`Group ${group.id} is not a task group.`)
  }
  const verified = await verifyTaskGroupArchive(groups, group, manifestPath)
  const prior = launchRow(groups, group.task.taskId)
  sql(groups)
    .prepare(
      "INSERT INTO bot_task_group_launches(task_id, group_id, request_fingerprint, state, launched_at, deleted_at) VALUES (?, ?, ?, 'deleting', ?, NULL) ON CONFLICT(task_id) DO UPDATE SET state = 'deleting'"
    )
    .run(group.task.taskId, group.id, group.task.requestFingerprint, Date.now())
  try {
    await groups.delete(group.id)
  } catch (error) {
    if (prior?.state === 'active') {
      sql(groups)
        .prepare("UPDATE bot_task_group_launches SET state = 'active' WHERE task_id = ?")
        .run(group.task.taskId)
    }
    throw error
  }
  sql(groups)
    .prepare(
      "UPDATE bot_task_group_launches SET state = 'archived', deleted_at = ? WHERE task_id = ?"
    )
    .run(Date.now(), group.task.taskId)
  return {
    deleted: true,
    groupId: group.id,
    taskId: group.task.taskId,
    snapshotSha256: verified.manifest.snapshot.sha256,
    archiveManifestPath: verified.manifestPath
  }
}
