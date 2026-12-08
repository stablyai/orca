import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readlink, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  GlobalRulesConflictResolution,
  GlobalRulesTargetId,
  GlobalRulesTargetSpec
} from '../../shared/global-rules/global-rules-types'
import {
  atomicWritePreservingSymlink,
  errorCode,
  isMissingError,
  symlinkPointsToCanonical
} from './global-rules-fs'
import {
  isManagedCopyHashMatch,
  sha256Buffer,
  type GlobalRulesManifest
} from './global-rules-manifest'
import { mergeImportedRules } from './global-rules-merge'
import { buildBackupFilePath, collapseHomeDisplayPath, pathsEqual } from './global-rules-paths'
import { restoreStashedOrAnnotateError } from './global-rules-place'

const BACKUP_WRITE_MAX_ATTEMPTS = 8

export type ExistingTargetResolution = {
  alreadyLinked?: true
  backupPath?: string
  stashedPath?: string
  canonicalContent: string
  canonicalExists: boolean
}

async function writeExclusiveBackup(
  backupDir: string,
  targetId: GlobalRulesTargetId,
  now: Date,
  data: string | Buffer
): Promise<string> {
  await mkdir(backupDir, { recursive: true })
  for (let attempt = 0; attempt < BACKUP_WRITE_MAX_ATTEMPTS; attempt += 1) {
    const candidate = buildBackupFilePath(backupDir, targetId, now)
    try {
      await writeFile(candidate, data, { flag: 'wx', mode: 0o600 })
      return candidate
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        continue
      }
      throw error
    }
  }
  throw new Error(`Could not allocate a unique backup path for ${targetId}.`)
}

async function stashExistingTarget(targetPath: string): Promise<string> {
  const stashedPath = join(dirname(targetPath), `.orca-replace-${process.pid}-${randomUUID()}.tmp`)
  await rename(targetPath, stashedPath)
  return stashedPath
}

export async function resolveExistingTargetForLink(args: {
  spec: GlobalRulesTargetSpec
  homeDir: string
  platform: NodeJS.Platform
  canonicalPath: string
  backupDir: string
  targetPath: string
  canonicalContent: string
  canonicalExists: boolean
  manifest: GlobalRulesManifest
  onConflict: GlobalRulesConflictResolution
  now: Date
}): Promise<ExistingTargetResolution> {
  const {
    spec,
    homeDir,
    platform,
    canonicalPath,
    backupDir,
    targetPath,
    manifest,
    onConflict,
    now
  } = args
  let { canonicalContent, canonicalExists } = args
  let entry
  try {
    entry = await lstat(targetPath)
  } catch (error) {
    if (isMissingError(error)) {
      return { canonicalContent, canonicalExists }
    }
    throw error
  }

  const display = collapseHomeDisplayPath(targetPath, homeDir, platform)
  const record = manifest.copies[spec.id]

  if (entry.isSymbolicLink()) {
    if (await symlinkPointsToCanonical(targetPath, canonicalPath, platform)) {
      return { alreadyLinked: true, canonicalContent, canonicalExists }
    }
    if (onConflict === 'refuse') {
      throw new Error(`A symlink already exists at ${display}.`)
    }
  } else if (entry.isDirectory()) {
    throw new Error(`Cannot link ${spec.displayName}: ${display} is a directory.`)
  } else if (!entry.isFile()) {
    throw new Error(`Cannot link ${spec.displayName}: ${display} is not a regular file.`)
  } else if (onConflict === 'refuse') {
    const preReadBuffer = await readFile(targetPath)
    const preReadOwned =
      record !== undefined &&
      pathsEqual(record.targetPath, targetPath, platform) &&
      isManagedCopyHashMatch(record, sha256Buffer(preReadBuffer))
    if (!preReadOwned) {
      throw new Error(`An existing file already exists at ${display}.`)
    }
  }

  let stashedPath: string
  try {
    stashedPath = await stashExistingTarget(targetPath)
  } catch (error) {
    if (isMissingError(error)) {
      return { canonicalContent, canonicalExists }
    }
    throw error
  }

  try {
    const stashedEntry = await lstat(stashedPath)
    let backupPath: string | undefined

    if (stashedEntry.isSymbolicLink()) {
      if (onConflict === 'refuse') {
        throw new Error(`A symlink already exists at ${display}.`)
      }
      let existingText: string | null = null
      try {
        const resolvedStat = await stat(stashedPath)
        if (!resolvedStat.isFile()) {
          throw new Error(
            `Cannot link ${spec.displayName}: ${display} does not point to a regular file.`
          )
        }
        existingText = await readFile(stashedPath, 'utf8')
      } catch (error) {
        if (!isMissingError(error)) {
          throw error
        }
        if (onConflict === 'import-and-replace') {
          throw new Error(`Cannot import from ${display}: symlink target does not exist.`)
        }
        const rawTarget = await readlink(stashedPath)
        backupPath = await writeExclusiveBackup(
          backupDir,
          spec.id,
          now,
          `# Dangling symlink backup\n# Original link: ${display}\n# Target: ${rawTarget}\n`
        )
      }
      if (existingText !== null) {
        backupPath = await writeExclusiveBackup(backupDir, spec.id, now, existingText)
        if (onConflict === 'import-and-replace') {
          canonicalContent = mergeImportedRules(canonicalContent, existingText, display)
          await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
          canonicalExists = true
        }
      }
      return { backupPath, stashedPath, canonicalContent, canonicalExists }
    }

    if (stashedEntry.isDirectory()) {
      throw new Error(`Cannot link ${spec.displayName}: ${display} is a directory.`)
    }
    if (!stashedEntry.isFile()) {
      throw new Error(`Cannot link ${spec.displayName}: ${display} is not a regular file.`)
    }

    const stashedBuffer = await readFile(stashedPath)
    const isOwnedCopy =
      record !== undefined &&
      pathsEqual(record.targetPath, targetPath, platform) &&
      isManagedCopyHashMatch(record, sha256Buffer(stashedBuffer))

    if (isOwnedCopy) {
      if (!canonicalExists) {
        canonicalContent = stashedBuffer.toString('utf8')
        await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
        canonicalExists = true
      }
      return { stashedPath, canonicalContent, canonicalExists }
    }

    if (onConflict === 'refuse') {
      throw new Error(`An existing file already exists at ${display}.`)
    }
    backupPath = await writeExclusiveBackup(backupDir, spec.id, now, stashedBuffer)
    if (onConflict === 'import-and-replace') {
      canonicalContent = mergeImportedRules(
        canonicalContent,
        stashedBuffer.toString('utf8'),
        display
      )
      await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
      canonicalExists = true
    }
    return { backupPath, stashedPath, canonicalContent, canonicalExists }
  } catch (error) {
    return await restoreStashedOrAnnotateError(stashedPath, targetPath, error)
  }
}
