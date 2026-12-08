import { randomUUID } from 'node:crypto'
import {
  chmod,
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
import { sha256Buffer } from './global-rules-manifest'
import { normalizeComparablePath, pathsEqual } from './global-rules-paths'

const CONFLICT_PREVIEW_MAX_CHARS = 500
const hostWriteQueues = new Map<string, Promise<unknown>>()

export async function withGlobalRulesLock<T>(
  canonicalPath: string,
  platform: NodeJS.Platform,
  fn: () => Promise<T>
): Promise<T> {
  const key = normalizeComparablePath(canonicalPath, platform)
  const previous = hostWriteQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(fn)
  hostWriteQueues.set(key, next)
  try {
    return await next
  } finally {
    if (hostWriteQueues.get(key) === next) {
      hostWriteQueues.delete(key)
    }
  }
}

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
    try {
      const entry = await lstat(filePath)
      if (entry.isSymbolicLink()) {
        const rawTarget = await readlink(filePath)
        return resolve(dirname(filePath), rawTarget)
      }
    } catch {
      // Fall through to lexical normalization.
    }
    return platform === 'win32' ? filePath : resolve(filePath)
  }
}

export async function pathsReferToSameFile(
  left: string,
  right: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  if (pathsEqual(left, right, platform)) {
    return true
  }
  const [realLeft, realRight] = await Promise.all([
    resolveRealOrNormalized(left, platform),
    resolveRealOrNormalized(right, platform)
  ])
  return pathsEqual(realLeft, realRight, platform)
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

async function resolveWriteDestination(filePath: string): Promise<string> {
  try {
    const entry = await lstat(filePath)
    if (entry.isSymbolicLink()) {
      try {
        return await realpath(filePath)
      } catch {
        const rawTarget = await readlink(filePath)
        return resolve(dirname(filePath), rawTarget)
      }
    }
  } catch (error) {
    if (!isMissingError(error)) {
      throw error
    }
  }
  return filePath
}

export async function ensureCanonicalFileExists(canonicalPath: string): Promise<void> {
  const writeDestination = await resolveWriteDestination(canonicalPath)
  await mkdir(dirname(writeDestination), { recursive: true })
  try {
    await writeFile(writeDestination, '', { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      throw error
    }
  }
}

export async function atomicWritePreservingSymlink(
  filePath: string,
  content: string
): Promise<void> {
  const writeDestination = await resolveWriteDestination(filePath)
  let destinationMode: number | undefined
  try {
    destinationMode = (await stat(writeDestination)).mode & 0o777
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
    if (destinationMode !== undefined) {
      await chmod(tempPath, destinationMode)
    }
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
  if (trimmedCanonical === trimmedImport) {
    return existingCanonical
  }
  return `${trimmedCanonical}\n\n<!-- Imported from ${sourceLabel} -->\n${trimmedImport}\n`
}
