import { lstatSync, statSync } from 'node:fs'
import { win32 } from 'node:path'
import { windowsSystem32Binary } from './windows-system-binary'

// Match libuv uv__search_path: only native .com/.exe binaries (never .bat/.cmd, which Node rejects without a shell).
const LIBUV_WINDOWS_EXTENSIONS = ['.com', '.exe'] as const
// cmd.exe runs these and also searches cwd first, so an explicit bare shim name resolves by its exact name.
const CMD_SHIM_EXTENSIONS = ['.cmd', '.bat'] as const
const CACHE_LIMIT = 256
const POSITIVE_CACHE_TTL_MS = 5_000
const NEGATIVE_CACHE_TTL_MS = 5_000

type CacheEntry = {
  resolved: string | null
  expiresAt: number
}

const executableCache = new Map<string, CacheEntry>()

export function clearWindowsPathExecutableCache(): void {
  executableCache.clear()
}

function pruneExecutableCache(now: number): void {
  for (const [key, entry] of executableCache) {
    if (now >= entry.expiresAt) {
      executableCache.delete(key)
    }
  }
  if (executableCache.size >= CACHE_LIMIT) {
    executableCache.clear()
  }
}

function firstEnvKey(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase()
  return Object.keys(env).find((key) => key.toLowerCase() === lower && env[key] !== undefined)
}

function defaultIsFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    // Store app aliases (WindowsApps\python.exe, winget.exe) are reparse points libuv launches but stat cannot follow.
    try {
      return !lstatSync(filePath).isDirectory()
    } catch {
      return false
    }
  }
}

export function isBareWindowsExecutable(program: string): boolean {
  return (
    program.length > 0 &&
    !program.includes('/') &&
    !program.includes('\\') &&
    !program.includes(':') &&
    !program.includes('\0')
  )
}

function candidateNames(program: string): string[] {
  const lower = program.toLowerCase()
  if ([...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
    return [program]
  }
  return LIBUV_WINDOWS_EXTENSIONS.map((ext) => `${program}${ext}`)
}

function probeWindowsPath(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => boolean
): string | null {
  const names = candidateNames(program)
  for (const rawEntry of pathValue.split(';')) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    // Skip empty and relative PATH entries (e.g. '.') so cwd is never searched.
    if (!trimmed || !win32.isAbsolute(trimmed)) {
      continue
    }
    for (const name of names) {
      const candidate = win32.join(trimmed, name)
      if (isFile(candidate)) {
        return candidate
      }
    }
  }
  for (const name of names) {
    const candidate = windowsSystem32Binary(name, env)
    if (isFile(candidate)) {
      return candidate
    }
  }
  return null
}

/**
 * Resolve a bare Windows executable strictly from absolute PATH entries and System32.
 * Returns null when absent (on win32 for bare names) so callers can fall back to shims or sentinels.
 */
export function resolveWindowsPathExecutableIfPresent(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (filePath: string) => boolean = defaultIsFile,
  options?: { now?: () => number; cache?: boolean }
): string | null {
  if (platform !== 'win32' || !isBareWindowsExecutable(program)) {
    return program
  }
  const pathKey = firstEnvKey(env, 'PATH')
  const fallbackPathKey = pathKey ? undefined : firstEnvKey(process.env, 'PATH')
  const pathValue =
    (pathKey ? env[pathKey] : fallbackPathKey ? process.env[fallbackPathKey] : undefined) ?? ''
  const systemRootKey = firstEnvKey(env, 'SystemRoot') ?? firstEnvKey(env, 'windir')
  const systemRootValue = (systemRootKey ? env[systemRootKey] : undefined) ?? ''

  const useCache = options?.cache ?? isFile === defaultIsFile
  const now = useCache ? (options?.now ? options.now() : Date.now()) : 0
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : ''
  if (useCache) {
    const cached = executableCache.get(cacheKey)
    if (cached !== undefined) {
      if (now < cached.expiresAt) {
        if (cached.resolved === null) {
          return null
        }
        if (isFile(cached.resolved)) {
          return cached.resolved
        }
      }
      executableCache.delete(cacheKey)
    }
  }

  const resolved = probeWindowsPath(program, pathValue, env, isFile)
  // Bound both positive and negative entries: avoids repeated sync PATH scans while still picking up
  // newly installed or higher-priority earlier-PATH binaries within the TTL.
  if (useCache) {
    if (executableCache.size >= CACHE_LIMIT) {
      pruneExecutableCache(now)
    }
    executableCache.set(cacheKey, {
      resolved,
      expiresAt: now + (resolved !== null ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
    })
  }
  return resolved
}

/**
 * Resolve a bare Windows executable strictly from absolute PATH entries and System32.
 * Never returns a bare name on win32: libuv searches cwd before PATH for bare names,
 * which would execute a repository-planted git.exe / git.com.
 */
export function resolveWindowsPathExecutable(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (filePath: string) => boolean = defaultIsFile,
  options?: { now?: () => number; cache?: boolean }
): string {
  const resolved = resolveWindowsPathExecutableIfPresent(program, env, platform, isFile, options)
  // Absent from PATH/System32: return a non-bare path so libuv fails with ENOENT instead of searching cwd.
  return resolved ?? windowsSystem32Binary(program, env)
}
