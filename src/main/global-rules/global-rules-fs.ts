import { randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  GLOBAL_RULES_TARGET_IDS,
  type GlobalRulesTargetId
} from '../../shared/global-rules/global-rules-types'
import {
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest
} from './global-rules-manifest'
import { pathsEqual } from './global-rules-paths'

const CONFLICT_PREVIEW_MAX_CHARS = 500
const SYMLINK_FALLBACK_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS', 'EROFS'])

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

export function isMissingError(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function resolveRealOrNormalized(
  filePath: string,
  platform: NodeJS.Platform
): Promise<string> {
  try {
    return await realpath(filePath)
  } catch {
    return platform === 'win32' ? filePath : resolve(filePath)
  }
}

export async function symlinkPointsToCanonical(
  linkPath: string,
  canonicalPath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const rawTarget = await readlink(linkPath)
    const resolvedTarget = resolve(dirname(linkPath), rawTarget)
    if (pathsEqual(resolvedTarget, canonicalPath, platform)) {
      return true
    }
    const [realTarget, realCanonical] = await Promise.all([
      resolveRealOrNormalized(resolvedTarget, platform),
      resolveRealOrNormalized(canonicalPath, platform)
    ])
    return pathsEqual(realTarget, realCanonical, platform)
  } catch {
    return false
  }
}

export async function atomicWritePreservingSymlink(
  filePath: string,
  content: string
): Promise<void> {
  let writeDestination = filePath
  try {
    const entry = await lstat(filePath)
    if (entry.isSymbolicLink()) {
      try {
        writeDestination = await realpath(filePath)
      } catch {
        const rawTarget = await readlink(filePath)
        writeDestination = resolve(dirname(filePath), rawTarget)
      }
    }
  } catch (error) {
    if (!isMissingError(error)) {
      throw error
    }
  }
  const dir = dirname(writeDestination)
  await mkdir(dir, { recursive: true })
  const tempPath = join(dir, `.AGENTS.md.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, content, 'utf8')
    await rename(tempPath, writeDestination)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function readPreview(filePath: string): Promise<string | undefined> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const trimmed = raw.trim()
    if (!trimmed) {
      return ''
    }
    return trimmed.length > CONFLICT_PREVIEW_MAX_CHARS
      ? `${trimmed.slice(0, CONFLICT_PREVIEW_MAX_CHARS)}…`
      : trimmed
  } catch {
    return undefined
  }
}

export async function readCanonicalInfo(canonicalPath: string): Promise<{
  exists: boolean
  content: string
  updatedAtMs: number | null
  hash: string | null
}> {
  try {
    const [info, buffer] = await Promise.all([stat(canonicalPath), readFile(canonicalPath)])
    return {
      exists: true,
      content: buffer.toString('utf8'),
      updatedAtMs: Math.round(info.mtimeMs),
      hash: sha256Buffer(buffer)
    }
  } catch (error) {
    if (isMissingError(error)) {
      return { exists: false, content: '', updatedAtMs: null, hash: null }
    }
    throw error
  }
}

export function mergeImportedRules(
  existingCanonical: string,
  importedContent: string,
  sourceLabel: string
): string {
  const trimmedImport = importedContent.trim()
  if (!trimmedImport) {
    return existingCanonical
  }
  const trimmedCanonical = existingCanonical.trim()
  if (!trimmedCanonical) {
    return `${trimmedImport}\n`
  }
  if (trimmedCanonical === trimmedImport || trimmedCanonical.includes(trimmedImport)) {
    return existingCanonical
  }
  return `${trimmedCanonical}\n\n<!-- Imported from ${sourceLabel} -->\n${trimmedImport}\n`
}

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
    await copyFile(canonicalPath, targetPath)
    const copied = await readFile(targetPath)
    const manifest = await readGlobalRulesManifest(manifestPath)
    manifest.copies[targetId] = {
      targetPath,
      sha256: sha256Buffer(copied),
      updatedAtMs: now.getTime()
    }
    await writeGlobalRulesManifest(manifestPath, manifest)
  }
}
