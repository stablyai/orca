import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

/** The text and mode an undo writes back; null when the text cannot be written back as the same entry. */
export async function readDeleteUndoSnapshot(
  context: RuntimeFileOperationArgs,
  file: { path: string; relativePath: string }
): Promise<{ content: string; mode: number | undefined } | null> {
  try {
    const [read, mode] = await Promise.all([
      readRuntimeFileContent({
        target: context.target,
        filePath: file.path,
        relativePath: file.relativePath,
        worktreeId: context.worktreeId ?? undefined,
        connectionId: context.connectionId
      }),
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
