import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  GLOBAL_RULES_TARGET_IDS,
  type GlobalRulesTargetId
} from '../../shared/global-rules/global-rules-types'
import { errorCode, isMissingError } from './global-rules-fs'
import {
  isManagedCopyHashMatch,
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest,
  type ManagedCopyRecord
} from './global-rules-manifest'
import { pathsEqual, resolveGlobalRulesTargetPath } from './global-rules-paths'

const SYMLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EROFS'])
const HARDLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EXDEV'])

async function writePrivateTempFile(
  dir: string,
  prefix: string,
  content: Buffer | string,
  mode?: number
): Promise<string> {
  const tempPath = join(dir, `.${prefix}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, content, { flag: 'wx', mode: 0o600 })
    if (mode !== undefined && process.platform !== 'win32') {
      await chmod(tempPath, mode)
    }
    return tempPath
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

async function moveIntoEmptyPath(sourcePath: string, targetPath: string): Promise<boolean> {
  try {
    await link(sourcePath, targetPath)
    await rm(sourcePath, { force: true }).catch(() => undefined)
    return true
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') {
      return false
    }
    if (!code || !HARDLINK_FALLBACK_CODES.has(code)) {
      throw error
    }
  }
  await rename(sourcePath, targetPath)
  return true
}

async function replaceManagedCopySafely(
  targetPath: string,
  canonicalContent: string,
  record: ManagedCopyRecord,
  mode: number
): Promise<boolean> {
  const dir = dirname(targetPath)
  const newTempPath = await writePrivateTempFile(dir, 'orca-copy-new', canonicalContent, mode)
  const displacedPath = join(dir, `.orca-copy-prev.${process.pid}.${randomUUID()}.tmp`)
  let displaced = false

  try {
    await rename(targetPath, displacedPath)
    displaced = true

    const displacedEntry = await lstat(displacedPath)
    const displacedBytes = displacedEntry.isFile() ? await readFile(displacedPath) : null
    const stillOwned =
      displacedEntry.isFile() &&
      !displacedEntry.isSymbolicLink() &&
      displacedBytes !== null &&
      isManagedCopyHashMatch(record, sha256Buffer(displacedBytes))

    if (!stillOwned) {
      await moveIntoEmptyPath(displacedPath, targetPath).catch(() => undefined)
      await rm(newTempPath, { force: true }).catch(() => undefined)
      return false
    }

    const placed = await moveIntoEmptyPath(newTempPath, targetPath)
    if (!placed) {
      await rm(newTempPath, { force: true }).catch(() => undefined)
      await rm(displacedPath, { force: true }).catch(() => undefined)
      return false
    }
    await rm(displacedPath, { force: true }).catch(() => undefined)
    return true
  } catch (error) {
    if (displaced) {
      await moveIntoEmptyPath(displacedPath, targetPath).catch(() => undefined)
    }
    await rm(newTempPath, { force: true }).catch(() => undefined)
    if (isMissingError(error)) {
      return false
    }
    throw error
  }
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
      pendingUpdates.push({ targetId, record, mode: entry.mode & 0o777 })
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
  symlinkFn: (target: string, path: string, type: 'file') => Promise<void>
  now: Date
}): Promise<void> {
  const { targetId, canonicalPath, targetPath, manifestPath, symlinkFn, now } = args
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
    const manifest = await readGlobalRulesManifest(manifestPath)
    if (manifest.copies[targetId]) {
      delete manifest.copies[targetId]
      await writeGlobalRulesManifest(manifestPath, manifest)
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
  try {
    await rename(tempPath, targetPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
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
