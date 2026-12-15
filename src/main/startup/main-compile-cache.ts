import { app } from 'electron'
import type { Dirent } from 'node:fs'
import { lstat, lutimes, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import module, { createRequire } from 'node:module'
import { homedir } from 'node:os'
<<<<<<< HEAD
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { TOPO_APP_ID } from '../../shared/remote-runtime/topod-distribution/local-build-compatibility'
=======
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import { ORCA_APP_ID } from '../../shared/remote-runtime/orcad-distribution/local-build-compatibility'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { enableLinearRegexpFallback } from './chromium-policy/linear-regexp-fallback'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'

export const MAIN_COMPILE_CACHE_DIRNAME = 'node-compile-cache'
export const MAIN_COMPILE_CACHE_GENERATE_ENV = 'TOPO_GENERATE_COMPILE_CACHE'
export const MAIN_COMPILE_CACHE_READY_MARKER = '.ready'
export const MAIN_COMPILE_CACHE_LAZY_PREFIX = 'main-lazy-'
const MAIN_COMPILE_CACHE_GENERATE_TIMEOUT_MS = 60_000
const MACOS_COMPILE_CACHE_PRUNE_FALLBACK_MS = 30_000
const MACOS_COMPILE_CACHE_STALE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

type CompileCacheGenerateApi = {
  getCompileCacheDir?: () => string | undefined
  flushCompileCache?: () => void
}

export function resolvePackagedMainCompileCacheDir(mainDir: string): string {
  return resolve(mainDir, '..', '..', '..', MAIN_COMPILE_CACHE_DIRNAME)
}

export function resolveMacMainCompileCacheRoot(homeDir: string = homedir()): string {
  return join(homeDir, 'Library', 'Caches', TOPO_APP_ID, MAIN_COMPILE_CACHE_DIRNAME)
}

function isSafeVersionSegment(version: string): boolean {
  return Boolean(version) && !/[\\/]/.test(version) && version !== '.' && version !== '..'
}

export async function pruneStaleMacMainCompileCaches(
  options: {
    homeDir?: string
    currentVersion?: string
    maxAgeMs?: number
    nowMs?: number
  } = {}
): Promise<void> {
  const homeDir = options.homeDir ?? homedir()
  const currentVersion = (options.currentVersion ?? app.getVersion()).trim()
  if (!homeDir || !isSafeVersionSegment(currentVersion)) {
    return
  }
  const cacheRoot = resolve(resolveMacMainCompileCacheRoot(homeDir))
  let realCacheRoot: string
  try {
    const stat = await lstat(cacheRoot)
    if (!stat.isDirectory()) {
      return
    }
    realCacheRoot = await realpath(cacheRoot)
  } catch {
    return
  }
  const nowMs = options.nowMs ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? MACOS_COMPILE_CACHE_STALE_MAX_AGE_MS
  const currentTarget = resolve(realCacheRoot, currentVersion)
  if (dirname(currentTarget) === realCacheRoot && isPathInside(realCacheRoot, currentTarget)) {
    try {
      const currentStat = await lstat(currentTarget)
      if (currentStat.isDirectory()) {
        const now = new Date(nowMs)
        await lutimes(currentTarget, now, now)
      }
    } catch {
      // Current version cache directory may not exist until quit flush.
    }
  }
  let entries: Dirent[]
  try {
    entries = await readdir(realCacheRoot, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === currentVersion) {
      continue
    }
    const target = resolve(realCacheRoot, entry.name)
    if (dirname(target) !== realCacheRoot || !isPathInside(realCacheRoot, target)) {
      continue
    }
    try {
      const entryStat = await lstat(target)
      if (nowMs - entryStat.mtimeMs < maxAgeMs) {
        continue
      }
      await rm(target, { recursive: true, force: true })
    } catch {
      // Another Topo instance may hold or have already removed the stale entry.
    }
  }
}

export function scheduleMacMainCompileCachePrune(
  options: {
    platform?: NodeJS.Platform
    isPackaged?: boolean
    env?: NodeJS.ProcessEnv
    schedule?: (task: () => void, fallbackMs: number) => void
    prune?: () => Promise<void>
    fallbackMs?: number
  } = {}
): boolean {
  const platform = options.platform ?? process.platform
  const isPackaged = options.isPackaged ?? app.isPackaged
  const env = options.env ?? process.env
  if (
    platform !== 'darwin' ||
    !isPackaged ||
    env[MAIN_COMPILE_CACHE_GENERATE_ENV] ||
    env.NODE_COMPILE_CACHE
  ) {
    return false
  }
  const schedule = options.schedule ?? runAfterFirstWindowShown
  const prune = options.prune ?? (() => pruneStaleMacMainCompileCaches())
  schedule(() => {
    void prune().catch(() => {})
  }, options.fallbackMs ?? MACOS_COMPILE_CACHE_PRUNE_FALLBACK_MS)
  return true
}

function isPathInside(
  parentDir: string,
  childPath: string,
  ignoreCase = process.platform === 'win32'
): boolean {
  if (!childPath) {
    return false
  }
  const parent = ignoreCase ? resolve(parentDir).toLowerCase() : resolve(parentDir)
  const child = ignoreCase ? resolve(childPath).toLowerCase() : resolve(childPath)
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export async function generateMainCompileCache(options: {
  mainDir: string
  api?: CompileCacheGenerateApi
  readDir?: (dir: string) => Promise<string[]>
  prepareLazyLoad?: () => void
  loadChunk?: (filePath: string) => unknown
  writeReadyMarker?: (filePath: string) => Promise<void>
}): Promise<number> {
  const api = options.api ?? module
  const cacheDir = resolvePackagedMainCompileCacheDir(options.mainDir)
  const activeDir = api.getCompileCacheDir?.()
  if (!activeDir || !isPathInside(cacheDir, activeDir)) {
    throw new Error(
      `Compile cache is not active under ${cacheDir} (active: ${activeDir ?? 'none'})`
    )
  }
  const chunksDir = join(options.mainDir, 'chunks')
  const entries = await (options.readDir ?? ((dir: string) => readdir(dir)))(chunksDir)
  const lazyChunks = entries
    .filter((name) => name.startsWith(MAIN_COMPILE_CACHE_LAZY_PREFIX) && name.endsWith('.js'))
    .sort()
  if (lazyChunks.length === 0) {
    throw new Error(`No ${MAIN_COMPILE_CACHE_LAZY_PREFIX}*.js chunks found in ${chunksDir}`)
  }
  // Normal startup flips V8's regexp flag after main-runtime/main-startup and before lazy chunks.
  const prepareLazyLoad = options.prepareLazyLoad ?? enableLinearRegexpFallback
  prepareLazyLoad()
  const loadChunk = options.loadChunk ?? createRequire(join(options.mainDir, 'index.js'))
  for (const name of lazyChunks) {
    loadChunk(join(chunksDir, name))
  }
  if (typeof api.flushCompileCache !== 'function') {
    throw new Error('node:module.flushCompileCache is unavailable')
  }
  api.flushCompileCache()
  // Node renames temporary writes to eight-digit hex filenames after persisting them.
  const cacheEntries = await readdir(activeDir, { withFileTypes: true })
  if (!cacheEntries.some((entry) => entry.isFile() && /^[0-9a-f]{8}$/.test(entry.name))) {
    throw new Error(`Compile cache flush produced no cache files in ${activeDir}`)
  }
  if (process.platform === 'darwin') {
    const resources = dirname(cacheDir)
    const runtimeFile = join(options.mainDir, 'main-runtime.js')
    const mainFiles = [
      runtimeFile,
      ...entries.filter((name) => name.endsWith('.js')).map((name) => join(chunksDir, name))
    ]
    const flushedFiles = new Set(
      cacheEntries.filter((entry) => entry.isFile()).map(({ name }) => name)
    )
    // Match Node's portable CommonJS key against the cache produced by this packaged runtime.
    const cjsSeed = crc32(Buffer.from([0]))
    const manifestEntries = mainFiles.flatMap((file) => {
      const key = crc32(relative(activeDir, file), cjsSeed).toString(16).padStart(8, '0')
      return flushedFiles.has(key) ? [{ module: relative(resources, file), file: key }] : []
    })
    if (!manifestEntries.some((entry) => entry.module === relative(resources, runtimeFile))) {
      throw new Error('Packaged Node did not produce the expected portable key for main-runtime.js')
    }
    await writeFile(
      join(cacheDir, 'manifest.json'),
      JSON.stringify({ tag: basename(activeDir), entries: manifestEntries })
    )
  }
  const writeReadyMarker = options.writeReadyMarker ?? ((filePath) => writeFile(filePath, ''))
  await writeReadyMarker(join(cacheDir, MAIN_COMPILE_CACHE_READY_MARKER))
  return lazyChunks.length
}

/** Build-time generation mode: warm every lazy main chunk, flush the cache, mark .ready, and exit without windows. */
export function runMainCompileCacheGenerationPreflight(
  mainDir: string,
  options: {
    env?: NodeJS.ProcessEnv
    isPackaged?: boolean
    platform?: NodeJS.Platform
    whenReady?: () => Promise<void>
    exit?: (code: number) => void
    hideDock?: () => void
    timeoutMs?: number
    generate?: (dir: string) => Promise<number>
  } = {}
): boolean {
  const env = options.env ?? process.env
  const isPackaged = options.isPackaged ?? app.isPackaged
  if (env[MAIN_COMPILE_CACHE_GENERATE_ENV] !== '1' || !isPackaged) {
    return false
  }
<<<<<<< HEAD
  env.TOPO_BACKGROUND_LAUNCH = '1'
=======
  // Only the entry shim can authorize a macOS generation launch from the staging marker.
  if (
    (options.platform ?? process.platform) === 'darwin' &&
    Reflect.get(globalThis, Symbol.for('orca.mainCompileCacheBuild')) !== true
  ) {
    return false
  }
  env.ORCA_BACKGROUND_LAUNCH = '1'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  const hideDock = options.hideDock ?? (() => app.dock?.hide())
  try {
    hideDock()
  } catch {
    // Headless or non-macOS environments have no dock.
  }
  const exit = options.exit ?? ((code: number) => app.exit(code))
  const timeoutMs = options.timeoutMs ?? MAIN_COMPILE_CACHE_GENERATE_TIMEOUT_MS
  let settled = false
  const finish = (code: number): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timeout)
    exit(code)
  }
  const timeout = setTimeout(() => {
    console.error('[compile-cache] generation timed out before app ready/flush completed')
    finish(1)
  }, timeoutMs)
  const whenReady = options.whenReady ?? (() => app.whenReady())
  const generate = options.generate ?? ((dir) => generateMainCompileCache({ mainDir: dir }))
  void whenReady()
    .then(async () => {
      await generate(mainDir)
      finish(0)
    })
    .catch((error) => {
      console.error('[compile-cache] generation failed:', error)
      finish(1)
    })
  return true
}
