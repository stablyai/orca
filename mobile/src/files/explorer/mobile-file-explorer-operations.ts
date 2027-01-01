import * as z from 'zod'
import { translate } from '../../i18n/mobile-i18n'
import { defineHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import {
  rpcResultVariant,
  rpcResultVariants
} from '../../transport/rpc/rpc-operation-result-reader'
import { FILE_READ_DIR_MAX_PAGE_ENTRIES } from '#shared/file-listing/file-dir-page'
import { compareDirEntries } from '#shared/file-listing/file-name-sort'
import { fileDirectoryEntriesSchema, fileDirectoryPageSchema } from './file-explorer-reply-schema'
import { fileDirectoryStorage } from './file-directory-storage'
import { DIRECTORY_PAGE_SIZE, type MobileDirEntry } from './file-tree'

// Skip refusals so the panel shows the host's own message.
// Malformed accepted listings throw into the panel’s inline load error instead of crashing a later tree render.
export const fileDirectoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.read-directory-or-skip',
    method: 'files.readDir',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariants<'directory-page' | 'directory-entries', DirectoryPage>([
      rpcResultVariant('directory-page', fileDirectoryPageSchema),
      rpcResultVariant(
        'directory-entries',
        fileDirectoryEntriesSchema.transform((entries) => ({
          entries,
          total: entries.length,
          hasMore: false,
          whole: true
        }))
      )
    ])
  })
)

const symlinkStatSchema = z.looseObject({
  isDirectory: z.boolean()
})

const fileSymlinkStatRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-symlink-stat',
    method: 'files.stat',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('explorer-symlink-stat', symlinkStatSchema)
  })
)

type SymlinkTargetKind = 'directory' | 'other' | 'transport-error'

export async function resolveSymlinkTargetKind(
  client: RpcClient,
  worktreeId: string,
  relativePath: string
): Promise<SymlinkTargetKind> {
  try {
    const response = await fileSymlinkStatRead.request(client, {
      worktree: `id:${worktreeId}`,
      relativePath
    })
    const stat = fileSymlinkStatRead.interpret(response)
    if (stat.accepted) {
      return stat.value.isDirectory ? 'directory' : 'other'
    }
    const code = response.ok ? undefined : response.error.code
    if (code === 'disconnected' || code === 'timeout') {
      return 'transport-error'
    }
    return 'other'
  } catch {
    // Disconnect/timeout errors do not prove the symlink points to a file.
    return 'transport-error'
  }
}

export type DirectoryRead = { entries: MobileDirEntry[]; total: number; hasMore: boolean }
type DirectoryPage = DirectoryRead & { whole?: boolean }

function loadFailed(): string {
  return translate('files.fileExplorerPanel.loadFailed', 'Unable to load files')
}

async function readDirectoryPage(
  client: RpcClient,
  worktreeId: string,
  relativePath: string,
  after: MobileDirEntry | undefined,
  limit: number
): Promise<DirectoryRead> {
  const response = await fileDirectoryRead.request(client, {
    worktree: `id:${worktreeId}`,
    relativePath,
    ...(after ? { after: { name: after.name, isDirectory: after.isDirectory } } : {}),
    limit
  })
  const directory = fileDirectoryRead.interpret(response)
  if (directory.accepted) {
    const { entries, total, hasMore, whole } = directory.value
    // A host older than paging ignores the cursor and sends the whole folder; keep what follows it.
    const rows =
      whole && after ? entries.filter((entry) => compareDirEntries(entry, after) > 0) : entries
    return { entries: rows, total, hasMore }
  }
  throw new Error((response.ok ? undefined : response.error.message) || loadFailed())
}

/** The page after `previous`'s last row, or null when that folder has no more to read. */
export async function readNextDirectoryPage(
  client: RpcClient,
  worktreeId: string,
  relativePath: string,
  previous: DirectoryRead | undefined,
  limit: number
): Promise<DirectoryRead | null> {
  if (!previous?.hasMore) {
    return null
  }
  const next = await readDirectoryPage(
    client,
    worktreeId,
    relativePath,
    previous.entries.at(-1),
    limit
  )
  return { ...next, entries: [...previous.entries, ...next.entries] }
}

// A refresh reads as many rows as were shown, so pages the user opened survive a reconnect.
async function readDirectory(
  client: RpcClient,
  worktreeId: string,
  relativePath: string,
  previous: DirectoryRead | undefined
): Promise<DirectoryRead> {
  const shown = previous?.entries.length ?? 0
  const pageLimit = (read: number) =>
    Math.min(FILE_READ_DIR_MAX_PAGE_ENTRIES, Math.max(DIRECTORY_PAGE_SIZE, shown - read))
  let read = await readDirectoryPage(client, worktreeId, relativePath, undefined, pageLimit(0))
  while (read.hasMore && read.entries.length < shown) {
    const next = await readNextDirectoryPage(
      client,
      worktreeId,
      relativePath,
      read,
      pageLimit(read.entries.length)
    )
    if (!next) {
      break
    }
    read = next
  }
  return read
}

// One listing per folder, so reopening a folder paints its last rows while it revalidates.
export const fileDirectoryQuery = defineHostQuery({
  ...fileDirectoryStorage,
  fetch: (client, target, input: { relativePath: string }, previous: DirectoryRead | undefined) =>
    readDirectory(client, target.worktree ?? '', input.relativePath, previous)
})
