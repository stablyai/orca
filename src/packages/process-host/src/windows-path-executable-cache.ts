import { win32 } from 'node:path'
import { windowsSystemRoot } from './windows-system-binary'

// Match libuv uv__search_path: only native .com/.exe binaries (never .bat/.cmd, which Node rejects without a shell).
export const LIBUV_WINDOWS_EXTENSIONS = ['.com', '.exe'] as const
// cmd.exe runs these and also searches cwd first, so an explicit bare shim name resolves by its exact name.
export const CMD_SHIM_EXTENSIONS = ['.cmd', '.bat'] as const
export const CACHE_LIMIT = 256
export const POSITIVE_CACHE_TTL_MS = 5_000
export const NEGATIVE_CACHE_TTL_MS = 5_000

export type CacheEntry = {
  resolved: string | null
  expiresAt: number
}

const executableCache = new Map<string, CacheEntry>()
export const inFlightLookups = new Map<string, Promise<string | null>>()
let cacheEpoch = 0

export function getCacheEpoch(): number {
  return cacheEpoch
}

export function clearExecutableResolutionCache(): void {
  executableCache.clear()
  inFlightLookups.clear()
  cacheEpoch += 1
}

export function getExecutableCacheEntry(key: string): CacheEntry | undefined {
  return executableCache.get(key)
}

export function deleteExecutableCacheEntry(key: string): void {
  executableCache.delete(key)
}

export function setExecutableCacheEntry(
  key: string,
  resolved: string | null,
  now: number,
  expectedEpoch: number
): void {
  if (expectedEpoch !== cacheEpoch) {
    return
  }
  for (const [entryKey, entry] of executableCache) {
    if (now >= entry.expiresAt) {
      executableCache.delete(entryKey)
    }
  }
  if (executableCache.size >= CACHE_LIMIT) {
    executableCache.clear()
  }
  executableCache.set(key, {
    resolved,
    expiresAt: now + (resolved !== null ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
  })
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

export function candidateNames(program: string): string[] {
  const lower = program.toLowerCase()
  if ([...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
    return [program]
  }
  return LIBUV_WINDOWS_EXTENSIONS.map((ext) => `${program}${ext}`)
}

export function candidateExtension(name: string): string {
  const lower = name.toLowerCase()
  const all = [...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS]
  return all.find((ext) => lower.endsWith(ext)) ?? ''
}

function firstEnvKey(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase()
  return Object.keys(env).find((key) => key.toLowerCase() === lower && env[key] !== undefined)
}

export function resolveWindowsPathEnv(env: NodeJS.ProcessEnv): {
  pathValue: string
  systemRoot: string
} {
  const pathKey = firstEnvKey(env, 'PATH')
  const fallbackPathKey = pathKey ? undefined : firstEnvKey(process.env, 'PATH')
  const pathValue =
    (pathKey ? env[pathKey] : fallbackPathKey ? process.env[fallbackPathKey] : undefined) ?? ''
  return { pathValue, systemRoot: windowsSystemRoot(env) }
}

export function absoluteWindowsPathEntries(pathValue: string): string[] {
  const entries: string[] = []
  for (const rawEntry of pathValue.split(';')) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    // Skip empty and relative PATH entries (e.g. '.') so cwd is never searched.
    if (trimmed && win32.isAbsolute(trimmed)) {
      entries.push(trimmed)
    }
  }
  return entries
}
