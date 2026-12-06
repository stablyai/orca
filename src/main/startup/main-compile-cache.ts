import { readdir, rm } from 'node:fs/promises'
import module from 'node:module'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'

export const MAIN_COMPILE_CACHE_DIRNAME = 'node-compile-cache'
export const MAIN_COMPILE_CACHE_FLUSH_FALLBACK_MS = 15_000

type CompileCacheFlushApi = {
  flushCompileCache?: () => void
}

export type MainCompileCachePathOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}

function readDefaultHomeDir(): string {
  try {
    return homedir()
  } catch {
    return ''
  }
}

export function sanitizeMainCompileCacheVersion(version: string): string | null {
  const trimmed = version.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[/\\\0]/.test(trimmed)) {
    return null
  }
  return trimmed
}

/** Per-user OS cache root for main's V8 compile cache; avoids app.getPath before Windows preflight and shared /tmp. */
export function resolveMainCompileCacheRoot(
  options: MainCompileCachePathOptions = {}
): string | null {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const pathMod = platform === 'win32' ? win32 : posix
  const absolute = (value: string | undefined): string | null => {
    const trimmed = value?.trim()
    return trimmed && pathMod.isAbsolute(trimmed) ? trimmed : null
  }
  const fallbackHome = (): string | null =>
    absolute(options.homeDir !== undefined ? options.homeDir : readDefaultHomeDir())

  if (platform === 'darwin') {
    const home = absolute(env.HOME) ?? fallbackHome()
    return home ? pathMod.join(home, 'Library', 'Caches', 'Orca', MAIN_COMPILE_CACHE_DIRNAME) : null
  }
  if (platform === 'win32') {
    const localAppData = absolute(env.LOCALAPPDATA)
    if (localAppData) {
      return pathMod.join(localAppData, 'Orca', MAIN_COMPILE_CACHE_DIRNAME)
    }
    const userProfile = absolute(env.USERPROFILE) ?? fallbackHome()
    return userProfile
      ? pathMod.join(userProfile, 'AppData', 'Local', 'Orca', MAIN_COMPILE_CACHE_DIRNAME)
      : null
  }
  const xdgCacheHome = absolute(env.XDG_CACHE_HOME)
  if (xdgCacheHome) {
    return pathMod.join(xdgCacheHome, 'orca', MAIN_COMPILE_CACHE_DIRNAME)
  }
  const home = absolute(env.HOME) ?? fallbackHome()
  return home ? pathMod.join(home, '.cache', 'orca', MAIN_COMPILE_CACHE_DIRNAME) : null
}

export function resolveMainCompileCacheDirectory(
  version: string,
  options: MainCompileCachePathOptions = {}
): string | null {
  const rootDir = resolveMainCompileCacheRoot(options)
  const safeVersion = sanitizeMainCompileCacheVersion(version)
  if (!rootDir || !safeVersion) {
    return null
  }
  const pathMod = (options.platform ?? process.platform) === 'win32' ? win32 : posix
  return pathMod.join(rootDir, safeVersion)
}

export async function pruneOldMainCompileCacheVersions(
  currentVersion: string,
  options: MainCompileCachePathOptions & { rootDir?: string | null } = {}
): Promise<void> {
  const safeVersion = sanitizeMainCompileCacheVersion(currentVersion)
  const rootDir =
    options.rootDir !== undefined ? options.rootDir : resolveMainCompileCacheRoot(options)
  if (!rootDir || !safeVersion) {
    return
  }
  let entries
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === safeVersion || !entry.isDirectory()) {
      continue
    }
    try {
      await rm(join(rootDir, entry.name), { recursive: true, force: true })
    } catch {
      // Best-effort cleanup; locked or unwritable sibling folders are retried on a future launch.
    }
  }
}

export function scheduleMainCompileCacheMaintenance(options: {
  isPackaged: boolean
  version: string
  afterFirstWindowShown: (task: () => void, fallbackMs: number) => void
  api?: CompileCacheFlushApi
  prune?: (version: string) => Promise<void>
  fallbackMs?: number
}): void {
  if (!options.isPackaged) {
    return
  }
  const api = options.api ?? module
  const prune = options.prune ?? pruneOldMainCompileCacheVersions
  const fallbackMs = options.fallbackMs ?? MAIN_COMPILE_CACHE_FLUSH_FALLBACK_MS
  options.afterFirstWindowShown(() => {
    try {
      api.flushCompileCache?.()
    } catch {
      // Unwritable or corrupt cache directories fail open without affecting startup.
    }
    void prune(options.version).catch(() => {})
  }, fallbackMs)
}
