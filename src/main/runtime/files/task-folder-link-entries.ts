import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024

export async function readTaskFolderLinkEntries(
  task: string,
  taskId: string
): Promise<Set<unknown> | null> {
  const file = join(task, '.orca-task-folder.json')
  if (!(await lstat(file)).isFile()) {
    return null
  }
  const { buffer } = await readNodeFileWithinLimit(file, MAX_MANIFEST_BYTES, {
    regularFileOnly: true
  })
  const manifest: unknown = JSON.parse(buffer.toString('utf8'))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('id' in manifest) ||
    manifest.id !== taskId ||
    !('taskRootPath' in manifest) ||
    manifest.taskRootPath !== task ||
    !('linkedRootEntries' in manifest) ||
    !Array.isArray(manifest.linkedRootEntries)
  ) {
    return null
  }

  return new Set(manifest.linkedRootEntries)
}
