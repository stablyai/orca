import {
  formatByteCeiling,
  REMOTE_IMPORT_MAX_FILE_BYTES,
  REMOTE_IMPORT_MAX_TOTAL_BYTES
} from '../../runtime-transfers/runtime-import-limits'
import { constants, type Stats } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { classifyImportSource } from './filesystem-import-source-stat'
import {
  lstat,
  open,
  readdirWithFileTypes,
  realpath
} from '../../../filesystem/asar-transparent-fs'
import { readImageFileSignature } from '../../../filesystem/local-file-io/local-regular-file-read'
import type {
  StagedRuntimeUploadEntry as StagedExternalImportEntry,
  StagedRuntimeUploadSource as StagedExternalImportSource
} from '#shared/file-import/runtime-upload-staging-contract'
import { errorMessage } from '#shared/errors/error-message'

class RuntimeUploadSymlinkError extends Error {}

/** Bytes this source contributes to the drop budget; 0 unless it staged. */
export function stagedRuntimeUploadByteLength(source: StagedExternalImportSource): number {
  if (source.status !== 'staged') {
    return 0
  }
  return source.entries.reduce(
    (total, entry) => (entry.kind === 'file' ? total + entry.byteLength : total),
    0
  )
}

/** @param totalBytesBefore Earlier staged bytes in this drop; the ceiling spans all sources.
 * @param options.nameExtensionlessImages Append a sniffed image suffix only in Orca-owned destinations. */
export async function stageOneSourceForRuntimeUpload(
  sourcePath: string,
  totalBytesBefore = 0,
  options: {
    nameExtensionlessImages?: boolean
    includeFolderEntries?: boolean
    skipNestedSymlinks?: boolean
  } = {}
): Promise<StagedExternalImportSource> {
  const resolvedSource = resolve(sourcePath)

  const classified = await classifyImportSource(sourcePath, resolvedSource)
  if ('rejection' in classified) {
    return classified.rejection
  }
  const sourceStat = classified.stat
  const sourceName = basename(resolvedSource)
  try {
    if (sourceStat.isDirectory()) {
      if (options.includeFolderEntries === false) {
        return {
          sourcePath,
          status: 'staged',
          name: sourceName,
          kind: 'directory',
          entries: []
        }
      }
      const skipNestedSymlinks = options.skipNestedSymlinks === true
      const stagedDirectory = await stageDirectoryEntries(
        resolvedSource,
        totalBytesBefore,
        skipNestedSymlinks
      )
      if (stagedDirectory.fileCount === 0 && stagedDirectory.skippedSymlinkCount > 0) {
        return { sourcePath, status: 'skipped', reason: 'symlink', kind: 'directory' }
      }
      return {
        sourcePath,
        status: 'staged',
        name: sourceName,
        kind: 'directory',
        entries: stagedDirectory.entries,
        ...(stagedDirectory.skippedSymlinkCount > 0
          ? { skippedSymlinkCount: stagedDirectory.skippedSymlinkCount }
          : {})
      }
    }
    const staged = await stageFileEntry(resolvedSource, '', {
      sourceStat,
      totalBytesBefore,
      detectImageExtension: options.nameExtensionlessImages === true && extname(sourceName) === ''
    })
    return {
      sourcePath,
      status: 'staged',
      // Extensionless drag images need a suffix for agents to recognize their format.
      name: staged.imageExtension ? `${sourceName}.${staged.imageExtension}` : sourceName,
      kind: 'file',
      entries: [staged.entry]
    }
  } catch (error) {
    if (error instanceof RuntimeUploadSymlinkError) {
      return { sourcePath, status: 'skipped', reason: 'symlink' }
    }
    return {
      sourcePath,
      status: 'failed',
      reason: errorMessage(error)
    }
  }
}

async function stageDirectoryEntries(
  rootPath: string,
  totalBytesBefore: number,
  skipNestedSymlinks: boolean
): Promise<{
  entries: StagedExternalImportEntry[]
  fileCount: number
  skippedSymlinkCount: number
}> {
  const entries: StagedExternalImportEntry[] = []
  let fileCount = 0
  let skippedSymlinkCount = 0
  let totalBytes = totalBytesBefore
  // Pin canonical root first; visit() then lstats the root fresh so a swap-to-symlink race is caught.
  const rootRealPath = await realpath(rootPath)

  async function stageNestedFile(childPath: string, childRelativePath: string): Promise<void> {
    try {
      const stagedFile = await stageFileEntry(childPath, childRelativePath, {
        rootRealPath,
        totalBytesBefore: totalBytes
      })
      totalBytes += stagedFile.byteLength
      fileCount += 1
      entries.push(stagedFile.entry)
    } catch (error) {
      if (skipNestedSymlinks && error instanceof RuntimeUploadSymlinkError) {
        skippedSymlinkCount += 1
        return
      }
      throw error
    }
  }

  async function visit(dirPath: string, dirRelativePath: string): Promise<void> {
    const dirStat = await lstat(dirPath)
    if (dirStat.isSymbolicLink()) {
      if (!skipNestedSymlinks || dirRelativePath === '') {
        throw new RuntimeUploadSymlinkError(
          `Symlink not allowed in '${dirRelativePath || basename(rootPath)}'`
        )
      }
      skippedSymlinkCount += 1
      return
    }
    if (!dirStat.isDirectory()) {
      throw new Error(`Unsupported file type in '${dirRelativePath || basename(rootPath)}'`)
    }
    await assertRealPathInsideRoot(rootRealPath, dirPath, dirRelativePath)
    entries.push({ relativePath: dirRelativePath, kind: 'directory' })
    const dirEntries = await readdirWithFileTypes(dirPath)
    for (const entry of dirEntries) {
      const childPath = join(dirPath, entry.name)
      const childRelativePath = normalizeRelativeUploadPath(relative(rootPath, childPath))
      if (entry.isSymbolicLink()) {
        if (!skipNestedSymlinks) {
          throw new RuntimeUploadSymlinkError(`Symlink not allowed in '${childRelativePath}'`)
        }
        skippedSymlinkCount += 1
        continue
      }
      if (entry.isDirectory()) {
        await visit(childPath, childRelativePath)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(`Unsupported file type in '${childRelativePath}'`)
      }
      await stageNestedFile(childPath, childRelativePath)
    }
  }

  await visit(rootPath, '')
  return { entries, fileCount, skippedSymlinkCount }
}

async function stageFileEntry(
  filePath: string,
  relativePath: string,
  options: {
    sourceStat?: Stats
    rootRealPath?: string
    totalBytesBefore: number
    detectImageExtension?: boolean
  }
): Promise<{ entry: StagedExternalImportEntry; byteLength: number; imageExtension?: string }> {
  const statResult = options.sourceStat ?? (await lstat(filePath))
  const displayPath = normalizeRelativeUploadPath(relativePath)
  // Keep the empty relative path in entries, but name the dropped file in errors.
  const displayName = displayPath || basename(filePath)
  if (statResult.isSymbolicLink()) {
    throw new RuntimeUploadSymlinkError(`Symlink not allowed in '${displayName}'`)
  }
  if (!statResult.isFile()) {
    throw new Error(`Unsupported file type in '${displayName}'`)
  }
  if (options.rootRealPath) {
    await assertRealPathInsideRoot(options.rootRealPath, filePath, displayName)
  }
  assertRemoteUploadBudget(displayName, statResult.size, options.totalBytesBefore + statResult.size)
  const fileHandle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const openedStat = await fileHandle.stat()
    if (!openedStat.isFile()) {
      throw new Error(`Unsupported file type in '${displayName}'`)
    }
    if (
      openedStat.size !== statResult.size ||
      (statResult.ino !== 0 && openedStat.ino !== 0 && openedStat.ino !== statResult.ino) ||
      (statResult.dev !== 0 && openedStat.dev !== 0 && openedStat.dev !== statResult.dev)
    ) {
      throw new Error(`File changed during upload staging: '${displayName}'`)
    }
    assertRemoteUploadBudget(
      displayName,
      openedStat.size,
      options.totalBytesBefore + openedStat.size
    )
    // Record identity for upload-time checks; size alone cannot detect same-size replacements.
    return {
      entry: {
        relativePath: displayPath,
        kind: 'file',
        byteLength: openedStat.size,
        inode: openedStat.ino,
        deviceId: openedStat.dev,
        modifiedAtMs: openedStat.mtimeMs
      },
      byteLength: openedStat.size,
      imageExtension: options.detectImageExtension
        ? (await readImageFileSignature(fileHandle))?.extension
        : undefined
    }
  } finally {
    await fileHandle.close()
  }
}

async function assertRealPathInsideRoot(
  rootRealPath: string,
  candidatePath: string,
  displayPath: string
): Promise<void> {
  const candidateRealPath = await realpath(candidatePath)
  const relativeToRoot = relative(rootRealPath, candidateRealPath)
  // ..name is valid; only .. and ../ paths escape.
  if (
    relativeToRoot !== '' &&
    (relativeToRoot === '..' || relativeToRoot.startsWith(`..${sep}`) || isAbsolute(relativeToRoot))
  ) {
    throw new Error(`Path escaped upload root during staging: '${displayPath}'`)
  }
}

function assertRemoteUploadBudget(
  displayName: string,
  fileBytes: number,
  totalBytes: number
): void {
  if (fileBytes > REMOTE_IMPORT_MAX_FILE_BYTES) {
    throw new Error(
      `'${displayName}' is ${formatByteCeiling(fileBytes)}, over the ` +
        `${formatByteCeiling(REMOTE_IMPORT_MAX_FILE_BYTES)} per-file remote import limit`
    )
  }
  if (totalBytes > REMOTE_IMPORT_MAX_TOTAL_BYTES) {
    throw new Error(
      `This import is ${formatByteCeiling(totalBytes)}, over the ` +
        `${formatByteCeiling(REMOTE_IMPORT_MAX_TOTAL_BYTES)} total remote import limit`
    )
  }
}

function normalizeRelativeUploadPath(path: string): string {
  // `\` is a legal name character on macOS and Linux.
  return (sep === '\\' ? path.replaceAll('\\', '/') : path).replace(/\/+/g, '/').replace(/^\/+/, '')
}
