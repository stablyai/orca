import { copyFile, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import type {
  GlobalRulesConflictResolution,
  GlobalRulesTargetSpec
} from '../../shared/global-rules/global-rules-types'
import {
  atomicWritePreservingSymlink,
  isMissingError,
  mergeImportedRules,
  symlinkPointsToCanonical
} from './global-rules-fs'
import { sha256Buffer, type GlobalRulesManifest } from './global-rules-manifest'
import { buildBackupFilePath, collapseHomeDisplayPath, pathsEqual } from './global-rules-paths'

export type ExistingTargetResolution = {
  alreadyLinked?: true
  backupPath?: string
  canonicalContent: string
  canonicalExists: boolean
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
    const existingText = await readFile(targetPath, 'utf8').catch(() => null)
    if (existingText !== null && (onConflict === 'backup-and-replace' || existingText.trim())) {
      await mkdir(backupDir, { recursive: true })
      backupPath = buildBackupFilePath(backupDir, spec.id, now)
      await writeFile(backupPath, existingText, 'utf8')
      if (onConflict === 'import-and-replace') {
        canonicalContent = mergeImportedRules(canonicalContent, existingText, display)
        await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
        canonicalExists = true
      }
    }
    await unlink(targetPath)
    return { backupPath, canonicalContent, canonicalExists }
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
    sha256Buffer(targetBuffer) === record.sha256

  if (isOwnedCopy) {
    if (!canonicalExists) {
      canonicalContent = targetBuffer.toString('utf8')
      await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
      canonicalExists = true
    }
    await unlink(targetPath)
    return { canonicalContent, canonicalExists }
  }

  if (onConflict === 'refuse') {
    throw new Error(`An existing file already exists at ${display}.`)
  }
  await mkdir(backupDir, { recursive: true })
  backupPath = buildBackupFilePath(backupDir, spec.id, now)
  await copyFile(targetPath, backupPath)
  if (onConflict === 'import-and-replace') {
    canonicalContent = mergeImportedRules(canonicalContent, targetBuffer.toString('utf8'), display)
    await atomicWritePreservingSymlink(canonicalPath, canonicalContent)
    canonicalExists = true
  }
  await unlink(targetPath)
  return { backupPath, canonicalContent, canonicalExists }
}
