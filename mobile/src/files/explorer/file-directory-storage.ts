import * as z from 'zod'
import type { PersistedHostFamily } from '../../query/host-query-persistence'
import type { DirectoryRead } from './mobile-file-explorer-operations'

/** The folder Files opens on. */
export const ROOT_DIRECTORY = { relativePath: '' }

// Kept apart from the explorer's reads so the page's first-paint keys don't pull them into boot.
export const fileDirectoryStorage: PersistedHostFamily<DirectoryRead> = {
  family: 'files.readDir',
  persist: {
    version: 1,
    dataSchema: z.object({
      entries: z.array(
        z.looseObject({
          name: z.string(),
          isDirectory: z.boolean(),
          isSymlink: z.boolean().optional()
        })
      ),
      total: z.number(),
      hasMore: z.boolean()
    })
  }
}
