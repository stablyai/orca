import { randomUUID } from 'node:crypto'
import {
  access,
  chmod,
  constants,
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
import { basename, dirname, join, resolve } from 'node:path'
import { lock } from 'proper-lockfile'
import { sha256Buffer } from './global-rules-manifest'
import { normalizeComparablePath, pathsEqual } from './global-rules-paths'

const CONFLICT_PREVIEW_MAX_CHARS = 500
const MAX_SYMLINK_DEPTH = 40
const GLOBAL_RULES_LOCK_FILE = '.orca-global-rules.lock'
const READ_ONLY_LOCK_CODES = new Set(['EACCES', 'EPERM', 'EROFS'])
const GLOBAL_RULES_LOCK_RETRIES = {
  retries: 20,
  factor: 1.3,
  minTimeout: 10,
  maxTimeout: 250,
  randomize: true
}
const hostWriteQueues = new Map<string, Promise<unknown>>()

export async function withGlobalRulesLock<T>(
  canonicalPath: string,
  platform: NodeJS.Platform,
  fn: () => Promise<T>,
  options?: { allowReadOnlyFallback?: boolean }
): Promise<T> {
  const key = normalizeComparablePath(canonicalPath, platform)
  const previous = hostWriteQueues.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const storageDir = dirname(canonicalPath)
      let compromised: Error | undefined
      let release: (() => Promise<void>) | undefined
      try {
        await mkdir(storageDir, { recursive: true })
        if (options?.allowReadOnlyFallback) {
          await access(storageDir, constants.W_OK)
        }
        release = await lock(storageDir, {
          lockfilePath: join(storageDir, GLOBAL_RULES_LOCK_FILE),
          realpath: false,
          retries: GLOBAL_RULES_LOCK_RETRIES,
          onCompromised: (error) => {
            compromised = error
          }
        })
      } catch (error) {
        const code = errorCode(error)
        if (!options?.allowReadOnlyFallback || !code || !READ_ONLY_LOCK_CODES.has(code)) {
          throw error
        }
      }
      try {
        const result = await fn()
        if (compromised) {
          throw new Error(`Lost the global-rules lock for ${storageDir} during the operation.`, {
            cause: compromised
          })
        }
        return result
      } finally {
        if (release && !compromised) {
          await release().catch(() => undefined)
        }
      }
    })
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

async function resolveSymlinkTarget(linkPath: string, rawTarget: string): Promise<string> {
  let parentDir = dirname(linkPath)
  try {
    parentDir = await realpath(parentDir)
  } catch (error) {
    if (!isMissingError(error)) {
      throw error
    }
  }
  return resolve(parentDir, rawTarget)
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
        return await resolveSymlinkTarget(filePath, rawTarget)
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

async function resolvePathWithRealParent(filePath: string): Promise<string> {
  const suffix = [basename(filePath)]
  let current = dirname(filePath)
  while (true) {
    try {
      return join(await realpath(current), ...suffix.toReversed())
    } catch (error) {
      if (!isMissingError(error)) {
        throw error
      }
      const parent = dirname(current)
      if (parent === current) {
        return filePath
      }
      suffix.push(basename(current))
      current = parent
    }
  }
}

export async function symlinkDirectlyTargetsCanonical(
  linkPath: string,
  canonicalPath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const rawTarget = await readlink(linkPath)
    const resolvedTarget = await resolveSymlinkTarget(linkPath, rawTarget)
    const [normalizedTarget, normalizedCanonical] = await Promise.all([
      resolvePathWithRealParent(resolvedTarget),
      resolvePathWithRealParent(canonicalPath)
    ])
    return pathsEqual(normalizedTarget, normalizedCanonical, platform)
  } catch {
    return false
  }
}

export async function symlinkPointsToCanonical(
  linkPath: string,
  canonicalPath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const rawTarget = await readlink(linkPath)
    const resolvedTarget = await resolveSymlinkTarget(linkPath, rawTarget)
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
  let current = filePath
  for (let depth = 0; depth < MAX_SYMLINK_DEPTH; depth += 1) {
    let entry
    try {
      entry = await lstat(current)
    } catch (error) {
      if (isMissingError(error)) {
        return current
      }
      throw error
    }
    if (!entry.isSymbolicLink()) {
      return current
    }
    try {
      return await realpath(current)
    } catch (error) {
      if (!isMissingError(error)) {
        throw error
      }
    }
    const rawTarget = await readlink(current)
    current = await resolveSymlinkTarget(current, rawTarget)
  }
  throw new Error(`Too many levels of symbolic links while resolving ${filePath}.`)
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
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    if (destinationMode !== undefined && process.platform !== 'win32') {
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
    const info = await stat(filePath)
    if (!info.isFile()) {
      return undefined
    }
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
