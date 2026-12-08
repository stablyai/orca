import { chmod, lstat, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  GLOBAL_RULES_TARGET_IDS,
  type GlobalRulesTargetId
} from '../../shared/global-rules/global-rules-types'
import { atomicWritePreservingSymlink, errorCode, isMissingError } from './global-rules-fs'
import {
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest
} from './global-rules-manifest'
import { pathsEqual } from './global-rules-paths'

const SYMLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EROFS'])

export async function refreshManagedCopies(args: {
  platform: NodeJS.Platform
  canonicalPath: string
  canonicalContent: string
  manifestPath: string
  now: Date
}): Promise<void> {
  const { platform, canonicalPath, canonicalContent, manifestPath, now } = args
  const manifest = await readGlobalRulesManifest(manifestPath)
  const newHash = sha256Buffer(canonicalContent)
  let changed = false

  for (const targetId of GLOBAL_RULES_TARGET_IDS) {
    const record = manifest.copies[targetId]
    if (!record) {
      continue
    }
    if (pathsEqual(record.targetPath, canonicalPath, platform)) {
      delete manifest.copies[targetId]
      changed = true
      continue
    }
    try {
      const entry = await lstat(record.targetPath)
      if (!entry.isFile() || entry.isSymbolicLink()) {
        delete manifest.copies[targetId]
        changed = true
        continue
      }
      const existing = await readFile(record.targetPath)
      // Never overwrite a fallback copy that the user modified outside Orca.
      if (sha256Buffer(existing) !== record.sha256 || record.sha256 === newHash) {
        continue
      }
      await atomicWritePreservingSymlink(record.targetPath, canonicalContent)
      manifest.copies[targetId] = {
        targetPath: record.targetPath,
        sha256: newHash,
        updatedAtMs: now.getTime()
      }
      changed = true
    } catch (error) {
      if (isMissingError(error)) {
        delete manifest.copies[targetId]
        changed = true
      }
    }
  }

  if (changed) {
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
  await mkdir(dirname(targetPath), { recursive: true })
  try {
    await symlinkFn(canonicalPath, targetPath, 'file')
    const manifest = await readGlobalRulesManifest(manifestPath)
    if (manifest.copies[targetId]) {
      delete manifest.copies[targetId]
      await writeGlobalRulesManifest(manifestPath, manifest)
    }
  } catch (error) {
    const code = errorCode(error)
    if (!code || !SYMLINK_FALLBACK_CODES.has(code)) {
      throw error
    }
    const [canonicalStat, canonicalBytes] = await Promise.all([
      stat(canonicalPath),
      readFile(canonicalPath)
    ])
    const mode = canonicalStat.mode & 0o777
    await writeFile(targetPath, canonicalBytes, { mode })
    if (process.platform !== 'win32') {
      await chmod(targetPath, mode)
    }
    const manifest = await readGlobalRulesManifest(manifestPath)
    manifest.copies[targetId] = {
      targetPath,
      sha256: sha256Buffer(canonicalBytes),
      updatedAtMs: now.getTime()
    }
    await writeGlobalRulesManifest(manifestPath, manifest)
  }
}
