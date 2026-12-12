import { basename, joinPath } from '@/lib/path'
import { translate } from '@/i18n/i18n'
import {
  isMissingRuntimePathError,
  statRuntimePath
} from '@/runtime/files/metadata/runtime-file-metadata-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { ImportItemResult } from '../../../../../../shared/file-import/filesystem-import-result'

type ImportedPasteItem = Extract<ImportItemResult, { status: 'imported' }>

/** Destination state captured right after the import; Undo deletes only while it still matches. */
type ImportedDestinationSnapshot =
  | { kind: 'file'; size: number }
  | { kind: 'directory'; entries: string[] }

export type TrackedImport = { item: ImportedPasteItem; snapshot: ImportedDestinationSnapshot }

/**
 * Fingerprint an imported destination: file size, or the recursive relative-path and
 * per-file-size listing of a directory. Null when the path is already gone.
 */
async function snapshotImportedDestination(
  context: RuntimeFileOperationArgs,
  destPath: string,
  kind: 'file' | 'directory'
): Promise<ImportedDestinationSnapshot | null> {
  if (kind === 'file') {
    try {
      const stat = await statRuntimePath(context, destPath)
      return { kind: 'file', size: stat.size }
    } catch (error) {
      if (isMissingRuntimePathError(error)) {
        return null
      }
      throw error
    }
  }
  const entries: string[] = []
  // 递归列举，深层目录里后来新增的内容也要能在撤销前被发现。
  const walk = async (dirPath: string, prefix: string): Promise<void> => {
    for (const entry of await readRuntimeDirectory(context, dirPath)) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory) {
        entries.push(`${relative}/`)
        await walk(joinPath(dirPath, entry.name), relative)
      } else if (entry.isSymlink) {
        // 符号链接指向的目标不受导入控制，只核对链接条目自身。
        entries.push(`${relative}@`)
      } else {
        const stat = await statRuntimePath(context, joinPath(dirPath, entry.name))
        entries.push(`${relative}:${stat.size}`)
      }
    }
  }
  try {
    await walk(destPath, '')
  } catch (error) {
    if (isMissingRuntimePathError(error)) {
      return null
    }
    throw error
  }
  return { kind: 'directory', entries: entries.sort() }
}

/** Capture every imported destination; destinations that already vanished stay out of undo history. */
export async function trackImportedDestinations(
  results: ImportItemResult[],
  buildContext: () => RuntimeFileOperationArgs
): Promise<TrackedImport[]> {
  const tracked: TrackedImport[] = []
  for (const item of results) {
    if (item.status !== 'imported') {
      continue
    }
    const snapshot = await snapshotImportedDestination(buildContext(), item.destPath, item.kind)
    if (snapshot !== null) {
      tracked.push({ item, snapshot })
    }
  }
  return tracked
}

/**
 * Re-check every tracked destination before an undo deletes anything:
 * vanished destinations drop out (nothing to delete), any changed destination refuses the
 * whole undo so content another process added after the paste is never discarded.
 */
export async function unchangedImportedDestinations(
  tracked: TrackedImport[],
  buildContext: () => RuntimeFileOperationArgs
): Promise<TrackedImport[]> {
  const unchanged: TrackedImport[] = []
  for (const entry of tracked) {
    const current = await snapshotImportedDestination(
      buildContext(),
      entry.item.destPath,
      entry.item.kind
    )
    if (current === null) {
      continue
    }
    // 结构化比对：体积/条目集合任一变化都视为粘贴后被改动。
    if (JSON.stringify(current) !== JSON.stringify(entry.snapshot)) {
      throw new Error(
        translate(
          'components.toastFallbacks.undoPasteKeptChangedDestination',
          "'{{name}}' changed after it was pasted, so Undo kept it.",
          { name: basename(entry.item.destPath) }
        )
      )
    }
    unchanged.push(entry)
  }
  return unchanged
}
