import { joinPath } from '@/lib/path'
import type { createRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { getTabEntryParentNotDirectoryMessage } from './tab-create-entry-copy'

type NewTabEntryFile = {
  context: RuntimeFileOperationArgs
  operations: {
    createRuntimePath: typeof createRuntimePath
    statRuntimePath: typeof statRuntimePath
  }
  relativePath: string
  worktreePath: string
}

function isExistsError(error: unknown): boolean {
  return /\bEEXIST\b|already exists|file exists/i.test(errorMessage(error))
}

async function createParentDirectoriesForNewFile(args: NewTabEntryFile): Promise<void> {
  const directorySegments = args.relativePath.split('/').slice(0, -1)
  let currentPath = args.worktreePath

  for (const segment of directorySegments) {
    currentPath = joinPath(currentPath, segment)
    try {
      // Authorize each parent before creating the next nested directory.
      await args.operations.createRuntimePath(args.context, currentPath, 'directory')
    } catch (error) {
      if (!isExistsError(error)) {
        throw error
      }
      const stat = await args.operations.statRuntimePath(args.context, currentPath)
      if (!stat.isDirectory) {
        throw new Error(getTabEntryParentNotDirectoryMessage(currentPath))
      }
    }
  }
}

/** Creates the file and its folders; false when the file was already there. */
export async function createTabEntryFile(args: NewTabEntryFile): Promise<boolean> {
  try {
    await createParentDirectoriesForNewFile(args)
    await args.operations.createRuntimePath(
      args.context,
      joinPath(args.worktreePath, args.relativePath),
      'file'
    )
    return true
  } catch (error) {
    if (!isExistsError(error)) {
      throw error
    }
    return false
  }
}
