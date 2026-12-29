import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import {
  readRuntimeDirectoryPage,
  runtimeDirectoryPagesSupported
} from '@/runtime/files/reads/runtime-directory-page-client'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { translate } from '@/i18n/i18n'
import { basename, dirname } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { FILE_READ_DIR_MAX_PAGE_ENTRIES } from '../../../../../../shared/file-listing/file-dir-page'
import {
  isConfirmedFileNotFoundError,
  isFileTooLargeToReadError
} from '../../../../../../shared/file-write/file-write-disk-precondition'

type DeleteUndoSnapshot = { content: string; mode: number | undefined }

function readExplorerFileContent(
  context: RuntimeFileOperationArgs,
  file: { path: string; relativePath: string }
): ReturnType<typeof readRuntimeFileContent> {
  return readRuntimeFileContent({
    target: context.target,
    filePath: file.path,
    relativePath: file.relativePath,
    worktreeId: context.worktreeId ?? undefined,
    connectionId: context.connectionId
  })
}

/** Lists in pages where the host serves them, because it refuses to send a big folder whole. */
async function findListedEntry(
  context: RuntimeFileOperationArgs,
  folder: string,
  name: string
): Promise<DirEntry | undefined> {
  if (!runtimeDirectoryPagesSupported(context, folder)) {
    return (await readRuntimeDirectory(context, folder)).find((entry) => entry.name === name)
  }
  let found: DirEntry | undefined
  let last: DirEntry | undefined
  let hasMore: boolean
  do {
    const page = await readRuntimeDirectoryPage(context, folder, {
      ...(last ? { after: { name: last.name, isDirectory: last.isDirectory } } : {}),
      limit: FILE_READ_DIR_MAX_PAGE_ENTRIES
    })
    found = page.entries.find((entry) => entry.name === name)
    last = page.entries.at(-1)
    hasMore = page.hasMore && last !== undefined
  } while (!found && hasMore)
  return found
}

async function isListedAsLink(context: RuntimeFileOperationArgs, path: string): Promise<boolean> {
  const parent = dirname(path)
  // Why: `C:` names the drive's current folder; the root of the drive is `C:\`.
  const folder = /^[A-Za-z]:$/.test(parent) ? path.slice(0, parent.length + 1) : parent
  const entry = await findListedEntry(context, folder, basename(path)).catch(() => undefined)
  // Without a listing to tell, only a search that follows links can have found one.
  return entry?.isSymlink ?? useAppStore.getState().settings?.followSymlinkedDirectories ?? false
}

/** The text and mode an undo writes back; null when the text cannot be written back as the same entry. */
export async function readDeleteUndoSnapshot(
  context: RuntimeFileOperationArgs,
  file: { path: string; relativePath: string; isSymlink?: boolean }
): Promise<DeleteUndoSnapshot | null> {
  // A link reads as its target's text, so Undo would write a copy in its place. Search rows come
  // from a list of paths and carry no link flag, so their folder's listing decides.
  if (file.isSymlink ?? (await isListedAsLink(context, file.path))) {
    return null
  }
  try {
    const [read, mode] = await Promise.all([
      readExplorerFileContent(context, file),
      // A failed stat or an older host restores the text with the default mode.
      statRuntimePath(context, file.path).then(
        (stats) => stats.mode,
        () => undefined
      )
    ])
    // U+FFFD may stand for bytes the decode replaced, so writing it back could damage the file.
    return read.isBinary || read.content.includes('\uFFFD') ? null : { content: read.content, mode }
  } catch {
    // Unreadable snapshots cannot safely support undo.
    return null
  }
}

/** Redo of a delete may remove only the text Undo restored, never text written since. */
export async function assertRestoredFileUnchanged(
  context: RuntimeFileOperationArgs,
  file: { name: string; path: string; relativePath: string },
  snapshot: DeleteUndoSnapshot
): Promise<void> {
  let current: string | undefined
  try {
    const read = await readExplorerFileContent(context, file)
    current = read.isBinary ? undefined : read.content
  } catch (error) {
    // A file already gone has nothing to protect; one too large to read has changed.
    if (isConfirmedFileNotFoundError(error)) {
      return
    }
    if (!isFileTooLargeToReadError(error)) {
      throw error
    }
  }
  if (current !== snapshot.content) {
    throw new Error(
      translate(
        'components.toastFallbacks.redoDeleteKeptChanges',
        "'{{name}}' changed after Undo restored it, so Redo kept it.",
        { name: file.name }
      )
    )
  }
}
