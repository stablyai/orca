import { lstatSync, statSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  absoluteWindowsPathEntries,
  candidateNames,
  clearExecutableResolutionCache,
  deleteExecutableCacheEntry,
  getCacheEpoch,
  getExecutableCacheEntry,
  isBareWindowsExecutable,
  resolveWindowsPathEnv,
  setExecutableCacheEntry
} from './windows-path-executable-cache'
import {
  resolveWindowsPathExecutableAsync,
  resolveWindowsPathExecutableIfPresentAsync,
  type ResolveWindowsPathExecutableAsyncOptions,
  type WindowsPathSlowProbeEvent
} from './windows-path-executable-async'
import { windowsSystem32Binary } from './windows-system-binary'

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

function probeWindowsPath(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => boolean
): string | null {
  const names = candidateNames(program)
  for (const entry of absoluteWindowsPathEntries(pathValue)) {
    for (const name of names) {
      const candidate = win32.join(entry, name)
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

export function clearWindowsPathExecutableCache(): void {
  clearExecutableResolutionCache()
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
  const { pathValue, systemRoot } = resolveWindowsPathEnv(env)
  const useCache = options?.cache ?? isFile === defaultIsFile
  const now = useCache ? (options?.now ? options.now() : Date.now()) : 0
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRoot}` : ''
  const epoch = getCacheEpoch()
  if (useCache) {
    const cached = getExecutableCacheEntry(cacheKey)
    if (cached !== undefined) {
      if (now < cached.expiresAt) {
        if (cached.resolved === null) {
          return null
        }
        if (isFile(cached.resolved)) {
          return cached.resolved
        }
      }
      deleteExecutableCacheEntry(cacheKey)
    }
  }

  const resolved = probeWindowsPath(program, pathValue, env, isFile)
  // Bound both positive and negative entries: avoids repeated sync PATH scans while still picking up
  // newly installed or higher-priority earlier-PATH binaries within the TTL.
  if (useCache) {
    setExecutableCacheEntry(cacheKey, resolved, now, epoch)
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

export {
  isBareWindowsExecutable,
  resolveWindowsPathExecutableAsync,
  resolveWindowsPathExecutableIfPresentAsync
}
export type { ResolveWindowsPathExecutableAsyncOptions, WindowsPathSlowProbeEvent }
