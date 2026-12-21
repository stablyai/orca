import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderRecord } from '../../../../shared/project/task-folder/task-folder-types'
import { rollbackTaskFolderItems, type TaskFolderRollbackItem } from './task-folder-git'

const NESTED_ROLLBACK_FAILED = 'taskFolderNestedRollbackFailed'

export function isTaskFolderNestedRollbackFailure(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as Record<string, unknown>)[NESTED_ROLLBACK_FAILED] === true
  )
}

export function buildTaskFolderRecord(args: {
  id: string
  projectId: string
  taskRootPath: string
  branchName: string
  members: TaskFolderRecord['members']
  extraRoots: string[]
  createdAt?: number
  updatedAt?: number
}): TaskFolderRecord {
  const now = args.createdAt ?? args.updatedAt ?? Date.now()
  return {
    id: args.id,
    projectId: args.projectId,
    taskRootPath: args.taskRootPath,
    branchName: args.branchName,
    members: args.members,
    extraRoots: args.extraRoots,
    createdAt: args.createdAt ?? now,
    updatedAt: args.updatedAt ?? now
  }
}

export async function rollbackTaskFolderCreationFailure(args: {
  items: readonly TaskFolderRollbackItem[]
  taskRootPath: string
  error: unknown
  record: unknown
}): Promise<void> {
  const rollback = await rollbackTaskFolderItems(args.items, args.taskRootPath)
  if (rollback.failedNested) {
    await fs
      .writeFile(
        path.join(args.taskRootPath, '.orca-task-folder.json'),
        JSON.stringify(args.record, null, 2),
        'utf8'
      )
      .catch(() => undefined)
    if (args.error && typeof args.error === 'object') {
      Object.defineProperty(args.error, NESTED_ROLLBACK_FAILED, {
        value: true,
        enumerable: false,
        configurable: true
      })
    }
  }
}
