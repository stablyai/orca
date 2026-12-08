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
  mergeImportedRules,
  symlinkPointsToCanonical
} from './global-rules-fs'
import {
  isManagedCopyHashMatch,
  sha256Buffer,
  type GlobalRulesManifest
} from './global-rules-manifest'
import { buildBackupFilePath, collapseHomeDisplayPath, pathsEqual } from './global-rules-paths'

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
  let backupPath: string | undefined

  if (entry.isSymbolicLink()) {
    if (await symlinkPointsToCanonical(targetPath, canonicalPath, platform)) {
      return { alreadyLinked: true, canonicalContent, canonicalExists }
    }
    if (onConflict === 'refuse') {
      throw new Error(`A symlink already exists at ${display}.`)
    }
    let existingText: string | null = null
    try {
      const resolvedStat = await stat(targetPath)
      if (!resolvedStat.isFile()) {
        throw new Error(
          `Cannot link ${spec.displayName}: ${display} does not point to a regular file.`
        )
      }
      existingText = await readFile(targetPath, 'utf8')
    } catch (error) {
      if (!isMissingError(error)) {
        throw error
      }
      if (onConflict === 'import-and-replace') {
        throw new Error(`Cannot import from ${display}: symlink target does not exist.`)
      }
      const rawTarget = await readlink(targetPath)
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
    const stashedPath = await stashExistingTarget(targetPath)
    return { backupPath, stashedPath, canonicalContent, canonicalExists }
  }

  if (entry.isDirectory()) {
    throw new Error(`Cannot link ${spec.displayName}: ${display} is a directory.`)
  }
  if (!entry.isFile()) {
    throw new Error(`Cannot link ${spec.displayName}: ${display} is not a regular file.`)
  }

  const record = manifest.copies[spec.id]
  const targetBuffer = await readFile(targetPath)
  const isOwnedCopy =
    record !== undefined &&
    pathsEqual(record.targetPath, targetPath, platform) &&
    isManagedCopyHashMatch(record, sha256Buffer(targetBuffer))

  if (isOwnedCopy) {
    if (!canonicalExists) {
      canonicalContent = targetBuffer.toString('utf8')
      await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
      canonicalExists = true
    }
    const stashedPath = await stashExistingTarget(targetPath)
    return { stashedPath, canonicalContent, canonicalExists }
  }

  if (onConflict === 'refuse') {
    throw new Error(`An existing file already exists at ${display}.`)
  }
  backupPath = await writeExclusiveBackup(backupDir, spec.id, now, targetBuffer)
  if (onConflict === 'import-and-replace') {
    canonicalContent = mergeImportedRules(canonicalContent, targetBuffer.toString('utf8'), display)
    await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
    canonicalExists = true
  }
  const stashedPath = await stashExistingTarget(targetPath)
  return { backupPath, stashedPath, canonicalContent, canonicalExists }
}
