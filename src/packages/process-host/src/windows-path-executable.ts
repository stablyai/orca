import { lstatSync, statSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  clearStalledWindowsPathDirectories,
  defaultIsFileAsync,
  normalizeWindowsDirKey,
  probeCandidateAsync,
  searchWindowsPathDirectories
} from './windows-path-probe-async'
import { windowsSystem32Binary, windowsSystemRoot } from './windows-system-binary'

// Match libuv uv__search_path: only native .com/.exe binaries (never .bat/.cmd, which Node rejects without a shell).
const LIBUV_WINDOWS_EXTENSIONS = ['.com', '.exe'] as const
// cmd.exe runs these and also searches cwd first, so an explicit bare shim name resolves by its exact name.
const CMD_SHIM_EXTENSIONS = ['.cmd', '.bat'] as const
const CACHE_LIMIT = 256
const POSITIVE_CACHE_TTL_MS = 5_000
const NEGATIVE_CACHE_TTL_MS = 5_000
const DEFAULT_PROBE_TIMEOUT_MS = 3_000

type CacheEntry = {
  resolved: string | null
  expiresAt: number
}

export type WindowsPathExecutableAsyncOptions = {
  now?: () => number
  cache?: boolean
  probeTimeoutMs?: number
}

export type WindowsPathExecutableAsyncResult = {
  resolved: string | null
  timedOut: boolean
}

const executableCache = new Map<string, CacheEntry>()
const inFlightAsync = new Map<string, Promise<WindowsPathExecutableAsyncResult>>()
let cacheGeneration = 0

export function clearWindowsPathExecutableCache(): void {
  cacheGeneration += 1
  executableCache.clear()
  inFlightAsync.clear()
  clearStalledWindowsPathDirectories()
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

function resolveEffectivePathValue(env: NodeJS.ProcessEnv): string {
  const pathKey = firstEnvKey(env, 'PATH')
  const fallbackPathKey = pathKey ? undefined : firstEnvKey(process.env, 'PATH')
  return (pathKey ? env[pathKey] : fallbackPathKey ? process.env[fallbackPathKey] : undefined) ?? ''
}

function storeExecutableCache(cacheKey: string, resolved: string | null, now: number): void {
  if (executableCache.size >= CACHE_LIMIT) {
    pruneExecutableCache(now)
  }
  executableCache.set(cacheKey, {
    resolved,
    expiresAt: now + (resolved !== null ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
  })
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
  for (const dir of searchWindowsPathDirectories(pathValue, env)) {
    for (const name of names) {
      const candidate = win32.join(dir, name)
      if (isFile(candidate)) {
        return candidate
      }
    }
  }
  return null
}

async function probeWindowsPathAsync(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => Promise<boolean>,
  probeTimeoutMs: number
): Promise<WindowsPathExecutableAsyncResult> {
  const names = candidateNames(program)
  let timedOut = false
  for (const dir of searchWindowsPathDirectories(pathValue, env)) {
    const dirKey = normalizeWindowsDirKey(dir)
    for (const name of names) {
      const candidate = win32.join(dir, name)
      const outcome = await probeCandidateAsync(candidate, dirKey, isFile, probeTimeoutMs)
      if (outcome === 'found') {
        return { resolved: candidate, timedOut }
      }
      if (outcome === 'timeout') {
        timedOut = true
        break
      }
    }
  }
  return { resolved: null, timedOut }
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
  const pathValue = resolveEffectivePathValue(env)
  const systemRootValue = windowsSystemRoot(env)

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
    cacheGeneration += 1
    storeExecutableCache(cacheKey, resolved, now)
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

/**
 * Async counterpart of `resolveWindowsPathExecutableIfPresent` that also reports whether any
 * earlier PATH probe timed out so security-sensitive callers (e.g. system gitconfig signing) can stay conservative.
 */
export async function resolveWindowsPathExecutableDetailedAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (filePath: string) => Promise<boolean> = defaultIsFileAsync,
  options?: WindowsPathExecutableAsyncOptions
): Promise<WindowsPathExecutableAsyncResult> {
  if (platform !== 'win32' || !isBareWindowsExecutable(program)) {
    return { resolved: program, timedOut: false }
  }
  const pathValue = resolveEffectivePathValue(env)
  const systemRootValue = windowsSystemRoot(env)

  const useCache = options?.cache ?? isFile === defaultIsFileAsync
  const now = useCache ? (options?.now ? options.now() : Date.now()) : 0
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : ''
  const probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS

  if (useCache) {
    const pending = inFlightAsync.get(cacheKey)
    if (pending) {
      return pending
    }
  }

  const startGeneration = cacheGeneration
  const run = async (): Promise<WindowsPathExecutableAsyncResult> => {
    if (useCache) {
      const cached = executableCache.get(cacheKey)
      if (cached !== undefined) {
        if (now < cached.expiresAt) {
          if (cached.resolved === null) {
            return { resolved: null, timedOut: false }
          }
          const cachedDirKey = normalizeWindowsDirKey(win32.dirname(cached.resolved))
          const outcome = await probeCandidateAsync(
            cached.resolved,
            cachedDirKey,
            isFile,
            probeTimeoutMs
          )
          if (outcome === 'found') {
            return { resolved: cached.resolved, timedOut: false }
          }
          if (outcome === 'timeout') {
            return { resolved: cached.resolved, timedOut: true }
          }
        }
        if (cacheGeneration === startGeneration && executableCache.get(cacheKey) === cached) {
          executableCache.delete(cacheKey)
        }
      }
    }

    const result = await probeWindowsPathAsync(program, pathValue, env, isFile, probeTimeoutMs)
    if (useCache && !result.timedOut && cacheGeneration === startGeneration) {
      storeExecutableCache(cacheKey, result.resolved, now)
    }
    return result
  }

  const promise = run()
  if (useCache) {
    inFlightAsync.set(cacheKey, promise)
    void promise.finally(() => {
      if (inFlightAsync.get(cacheKey) === promise) {
        inFlightAsync.delete(cacheKey)
      }
    })
  }
  return promise
}

/** Async counterpart of `resolveWindowsPathExecutableIfPresent`. */
export async function resolveWindowsPathExecutableIfPresentAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (filePath: string) => Promise<boolean> = defaultIsFileAsync,
  options?: WindowsPathExecutableAsyncOptions
): Promise<string | null> {
  const { resolved } = await resolveWindowsPathExecutableDetailedAsync(
    program,
    env,
    platform,
    isFile,
    options
  )
  return resolved
}

/** Async counterpart of `resolveWindowsPathExecutable`. */
export async function resolveWindowsPathExecutableAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile: (filePath: string) => Promise<boolean> = defaultIsFileAsync,
  options?: WindowsPathExecutableAsyncOptions
): Promise<string> {
  const resolved = await resolveWindowsPathExecutableIfPresentAsync(
    program,
    env,
    platform,
    isFile,
    options
  )
  // Absent from PATH/System32: return a non-bare path so libuv fails with ENOENT instead of searching cwd.
  return resolved ?? windowsSystem32Binary(program, env)
}
