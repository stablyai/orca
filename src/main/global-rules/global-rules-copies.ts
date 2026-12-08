import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  GLOBAL_RULES_TARGET_IDS,
  type GlobalRulesTargetId
} from '../../shared/global-rules/global-rules-types'
import { errorCode, isMissingError, symlinkDirectlyTargetsCanonical } from './global-rules-fs'
import {
  isManagedCopyHashMatch,
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest,
  type ManagedCopyRecord
} from './global-rules-manifest'
import { pathsEqual, resolveGlobalRulesTargetPath } from './global-rules-paths'
import {
  HARDLINK_FALLBACK_CODES,
  moveIntoEmptyPath,
  writePrivateTempFile
} from './global-rules-place'

const SYMLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EROFS'])

async function replaceManagedCopySafely(
  targetPath: string,
  canonicalContent: string,
  record: ManagedCopyRecord,
  mode: number
): Promise<boolean> {
  const dir = dirname(targetPath)
  const newTempPath = await writePrivateTempFile(dir, 'orca-copy-new', canonicalContent, mode)
  const snapshotPath = join(dir, `.orca-copy-snap.${process.pid}.${randomUUID()}.tmp`)
  let hasSnapshot = false

  const cleanupBoth = async (): Promise<void> => {
    await rm(newTempPath, { force: true }).catch(() => undefined)
    if (hasSnapshot) {
      await rm(snapshotPath, { force: true }).catch(() => undefined)
    }
  }

  try {
    const initialEntry = await lstat(targetPath)
    if (!initialEntry.isFile() || initialEntry.isSymbolicLink()) {
      await cleanupBoth()
      return false
    }
    try {
      await link(targetPath, snapshotPath)
      hasSnapshot = true
    } catch (error) {
      const code = errorCode(error)
      if (!code || !HARDLINK_FALLBACK_CODES.has(code)) {
        throw error
      }
    }

    const inspectPath = hasSnapshot ? snapshotPath : targetPath
    const beforeEntry = await lstat(inspectPath)
    if (
      !beforeEntry.isFile() ||
      beforeEntry.isSymbolicLink() ||
      !isManagedCopyHashMatch(record, sha256Buffer(await readFile(inspectPath)))
    ) {
      await cleanupBoth()
      return false
    }
    if (hasSnapshot) {
      const liveEntry = await lstat(targetPath)
      const sameInode =
        beforeEntry.ino === 0 ||
        (liveEntry.ino === beforeEntry.ino && liveEntry.dev === beforeEntry.dev)
      if (!liveEntry.isFile() || liveEntry.isSymbolicLink() || !sameInode) {
        await cleanupBoth()
        return false
      }
    }

    await rename(newTempPath, targetPath)
  } catch (error) {
    await cleanupBoth()
    if (isMissingError(error)) {
      return false
    }
    throw error
  }

  if (hasSnapshot) {
    try {
      const afterHash = sha256Buffer(await readFile(snapshotPath))
      if (!isManagedCopyHashMatch(record, afterHash)) {
        throw new Error(
          `Detected concurrent edits to ${targetPath}; preserved displaced file at ${snapshotPath}.`
        )
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes(snapshotPath)) {
        throw error
      }
      throw new Error(
        `Could not verify displaced copy for ${targetPath}; preserved snapshot at ${snapshotPath}.`,
        { cause: error }
      )
    }
    await rm(snapshotPath, { force: true }).catch(() => undefined)
  }

  return true
}

export async function refreshManagedCopies(args: {
  homeDir: string
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  canonicalPath: string
  canonicalContent: string
  manifestPath: string
  now: Date
}): Promise<void> {
  const { homeDir, env, platform, canonicalPath, canonicalContent, manifestPath, now } = args
  const manifest = await readGlobalRulesManifest(manifestPath)
  const newHash = sha256Buffer(canonicalContent)
  let manifestChanged = false
  const pendingUpdates: {
    targetId: GlobalRulesTargetId
    record: ManagedCopyRecord
    mode: number
  }[] = []

  for (const targetId of GLOBAL_RULES_TARGET_IDS) {
    const record = manifest.copies[targetId]
    if (!record) {
      continue
    }
    if (pathsEqual(record.targetPath, canonicalPath, platform)) {
      delete manifest.copies[targetId]
      manifestChanged = true
      continue
    }
    const currentTargetPath = resolveGlobalRulesTargetPath(targetId, homeDir, env, platform)
    if (!pathsEqual(record.targetPath, currentTargetPath, platform)) {
      continue
    }
    try {
      const entry = await lstat(record.targetPath)
      if (!entry.isFile() || entry.isSymbolicLink()) {
        delete manifest.copies[targetId]
        manifestChanged = true
        continue
      }
      const existingHash = sha256Buffer(await readFile(record.targetPath))
      // Never overwrite a fallback copy that the user modified outside Orca.
      if (!isManagedCopyHashMatch(record, existingHash)) {
        continue
      }
      if (existingHash === newHash) {
        if (record.sha256 !== newHash || record.pendingSha256 !== undefined) {
          manifest.copies[targetId] = {
            targetPath: record.targetPath,
            sha256: newHash,
            updatedAtMs: now.getTime()
          }
          manifestChanged = true
        }
        continue
      }
      const promotedRecord: ManagedCopyRecord =
        existingHash === record.sha256
          ? {
              targetPath: record.targetPath,
              sha256: record.sha256,
              updatedAtMs: record.updatedAtMs
            }
          : {
              targetPath: record.targetPath,
              sha256: existingHash,
              updatedAtMs: now.getTime()
            }
      pendingUpdates.push({ targetId, record: promotedRecord, mode: entry.mode & 0o777 })
    } catch (error) {
      if (isMissingError(error)) {
        delete manifest.copies[targetId]
        manifestChanged = true
      }
    }
  }

  if (pendingUpdates.length > 0) {
    for (const { targetId, record } of pendingUpdates) {
      manifest.copies[targetId] = { ...record, pendingSha256: newHash }
    }
    await writeGlobalRulesManifest(manifestPath, manifest)
    manifestChanged = false

    for (const { targetId, record, mode } of pendingUpdates) {
      const replaced = await replaceManagedCopySafely(
        record.targetPath,
        canonicalContent,
        record,
        mode
      )
      manifest.copies[targetId] = replaced
        ? {
            targetPath: record.targetPath,
            sha256: newHash,
            updatedAtMs: now.getTime()
          }
        : {
            targetPath: record.targetPath,
            sha256: record.sha256,
            updatedAtMs: record.updatedAtMs
          }
      manifestChanged = true
    }
  }

  if (manifestChanged) {
    await writeGlobalRulesManifest(manifestPath, manifest)
  }
}

export async function placeLinkOrManagedCopy(args: {
  targetId: GlobalRulesTargetId
  canonicalPath: string
  targetPath: string
  manifestPath: string
  platform: NodeJS.Platform
  symlinkFn: (target: string, path: string, type: 'file') => Promise<void>
  now: Date
}): Promise<void> {
  const { targetId, canonicalPath, targetPath, manifestPath, platform, symlinkFn, now } = args
  const targetDir = dirname(targetPath)
  await mkdir(targetDir, { recursive: true })

  let symlinkFallback = false
  try {
    await symlinkFn(canonicalPath, targetPath, 'file')
  } catch (error) {
    const code = errorCode(error)
    if (!code || !SYMLINK_FALLBACK_CODES.has(code)) {
      throw error
    }
    symlinkFallback = true
  }

  if (!symlinkFallback) {
    try {
      const manifest = await readGlobalRulesManifest(manifestPath)
      if (manifest.copies[targetId]) {
        delete manifest.copies[targetId]
        await writeGlobalRulesManifest(manifestPath, manifest)
      }
    } catch (error) {
      try {
        const placedEntry = await lstat(targetPath)
        if (
          placedEntry.isSymbolicLink() &&
          (await symlinkDirectlyTargetsCanonical(targetPath, canonicalPath, platform))
        ) {
          await rm(targetPath, { force: true })
        }
      } catch {
        // Best-effort cleanup of the symlink created before manifest cleanup failed.
      }
      throw error
    }
    return
  }

  const [canonicalStat, canonicalBytes] = await Promise.all([
    stat(canonicalPath),
    readFile(canonicalPath)
  ])
  const mode = canonicalStat.mode & 0o777
  const canonicalHash = sha256Buffer(canonicalBytes)
  const tempPath = await writePrivateTempFile(targetDir, 'orca-copy-init', canonicalBytes, mode)
  let placed = false
  try {
    placed = await moveIntoEmptyPath(tempPath, targetPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
  if (!placed) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw new Error(`A file already exists at ${targetPath}.`)
  }

  try {
    const manifest = await readGlobalRulesManifest(manifestPath)
    manifest.copies[targetId] = {
      targetPath,
      sha256: canonicalHash,
      updatedAtMs: now.getTime()
    }
    await writeGlobalRulesManifest(manifestPath, manifest)
  } catch (error) {
    try {
      const placedEntry = await lstat(targetPath)
      if (placedEntry.isFile() && !placedEntry.isSymbolicLink()) {
        const placedHash = sha256Buffer(await readFile(targetPath))
        if (placedHash === canonicalHash) {
          await rm(targetPath, { force: true })
        }
      }
    } catch {
      // Best-effort cleanup of the unrecorded fallback copy.
    }
    throw error
  }
}
