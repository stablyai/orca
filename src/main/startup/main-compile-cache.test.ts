import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainCompileCacheEnableBanner } from '../../../config/build-plugins/main-cjs-entry-shim'
import {
  generateMainCompileCache,
  MAIN_COMPILE_CACHE_DIRNAME,
  MAIN_COMPILE_CACHE_GENERATE_ENV,
  MAIN_COMPILE_CACHE_READY_MARKER,
  pruneStaleMacMainCompileCaches,
  resolveMacMainCompileCacheRoot,
  resolvePackagedMainCompileCacheDir,
  runMainCompileCacheGenerationPreflight,
  scheduleMacMainCompileCachePrune
} from './main-compile-cache'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    whenReady: () => Promise.resolve(),
    exit: () => {},
    dock: { hide: () => {} },
    getPath: () => '',
    getVersion: () => '1.0.0',
    once: () => {}
  }
}))

const tempDirs: string[] = []
const readOnlyPaths: string[] = []

function markReadOnly(target: string): void {
  if (process.platform === 'win32') {
    return
  }
  chmodSync(target, 0o555)
  readOnlyPaths.push(target)
}

function makeTempAppTree(): { root: string; mainDir: string; cacheDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'topo-compile-cache-'))
  tempDirs.push(root)
  const mainDir = join(root, 'app.asar', 'out', 'main')
  mkdirSync(join(mainDir, 'chunks'), { recursive: true })
  return { root, mainDir, cacheDir: join(root, MAIN_COMPILE_CACHE_DIRNAME) }
}

function runShimBanner(options: {
  mainDir: string
  isPackaged: boolean
  platform?: NodeJS.Platform
  homeDir?: string
  version?: string
  env?: Record<string, string | undefined>
  enableCompileCache: (opts: unknown) => unknown
  activeCacheDir?: string
  fileSystem?: Partial<typeof NodeFs>
}): void {
  const prevGenerate = process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
  const prevNodeCache = process.env.NODE_COMPILE_CACHE
  const prevPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  for (const key of [MAIN_COMPILE_CACHE_GENERATE_ENV, 'NODE_COMPILE_CACHE'] as const) {
    if (options.env && key in options.env) {
      const val = options.env[key]
      if (val === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = val
      }
    } else {
      delete process.env[key]
    }
  }
  const targetPlatform =
    options.platform ?? (process.platform === 'darwin' ? 'linux' : process.platform)
  if (targetPlatform !== process.platform) {
    Object.defineProperty(process, 'platform', { value: targetPlatform, configurable: true })
  }
  const fakeRequire = (id: string): unknown => {
    if (id === 'electron') {
      return {
        app: {
          isPackaged: options.isPackaged,
          getVersion: () => options.version ?? '1.4.288'
        }
      }
    }
    if (id === 'node:os' && options.homeDir !== undefined) {
      return { homedir: () => options.homeDir }
    }
    if (id === 'node:module') {
      return {
        constants: { compileCacheStatus: { ENABLED: 1 } },
        enableCompileCache: options.enableCompileCache,
        getCompileCacheDir: () => options.activeCacheDir
      }
    }
    if (id === 'node:fs' && options.fileSystem) {
      return { ...require(id), ...options.fileSystem }
    }
    return require(id)
  }
  try {
    const fn = new Function('require', '__dirname', createMainCompileCacheEnableBanner())
    fn(fakeRequire, options.mainDir)
  } finally {
    if (prevPlatform) {
      Object.defineProperty(process, 'platform', prevPlatform)
    }
    if (prevGenerate === undefined) {
      delete process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
    } else {
      process.env[MAIN_COMPILE_CACHE_GENERATE_ENV] = prevGenerate
    }
    if (prevNodeCache === undefined) {
      delete process.env.NODE_COMPILE_CACHE
    } else {
      process.env.NODE_COMPILE_CACHE = prevNodeCache
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, Symbol.for('topo.mainCompileCacheBuild'))
  while (readOnlyPaths.length > 0) {
    try {
      chmodSync(readOnlyPaths.pop()!, 0o755)
    } catch {
      // Directory may already have been removed by the test.
    }
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('main-cjs-entry-shim compile cache banner', () => {
  it('ignores the generation flag in an installed macOS bundle', () => {
    const { root, mainDir, cacheDir } = makeTempAppTree()
    const homeDir = join(root, 'home')
    const env = { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' }
    const calls: unknown[] = []
    const launch = () =>
      runShimBanner({
        mainDir,
        isPackaged: true,
        platform: 'darwin',
        homeDir,
        env,
        enableCompileCache: (options) => calls.push(options)
      })

    launch()
    expect(calls.pop()).toEqual({
      directory: join(resolveMacMainCompileCacheRoot(homeDir), '1.4.288'),
      portable: true
    })
    expect(
      runMainCompileCacheGenerationPreflight(mainDir, { env, isPackaged: true, platform: 'darwin' })
    ).toBe(false)

    mkdirSync(cacheDir)
    writeFileSync(join(cacheDir, '.generating'), '')
    launch()
    expect(calls.pop()).toEqual({ directory: cacheDir, portable: true })
  })

  it.skipIf(process.platform === 'win32')('seeds an empty macOS cache without listing it', () => {
    const { root, mainDir, cacheDir } = makeTempAppTree()
    const tag = 'v24.23.0-arm64-540de6a9'
    const activeCacheDir = join(root, 'active', tag)
    const shippedEntry = join(cacheDir, tag, 'deadbeef')
    mkdirSync(activeCacheDir, { recursive: true })
    mkdirSync(join(cacheDir, tag), { recursive: true })
    writeFileSync(shippedEntry, 'cache data')
    writeFileSync(
      join(cacheDir, 'manifest.json'),
      JSON.stringify({
        tag,
        entries: [{ module: 'app.asar/out/main/main-runtime.js', file: 'deadbeef' }]
      })
    )
    runShimBanner({
      mainDir,
      isPackaged: true,
      platform: 'darwin',
      homeDir: join(root, 'home'),
      activeCacheDir,
      enableCompileCache: () => ({ status: 1 }),
      fileSystem: {
        readdirSync: () => {
          throw new Error('Full directory enumeration is unavailable')
        }
      }
    })
    expect(readlinkSync(join(activeCacheDir, '575cbe25'))).toBe(shippedEntry)
  })

  it('stays inert when unpackaged, when cache dir is missing, or when only foreign/invalid tags exist', () => {
    const { mainDir, cacheDir } = makeTempAppTree()
    const calls: unknown[] = []
    const enableCompileCache = (opts: unknown) => calls.push(opts)

    // Unpackaged dev build
    runShimBanner({ mainDir, isPackaged: false, enableCompileCache })
    // Packaged build with no cache directory
    runShimBanner({ mainDir, isPackaged: true, enableCompileCache })
    // Packaged build with a file blocking the cache directory path
    writeFileSync(cacheDir, 'not-a-dir')
    runShimBanner({ mainDir, isPackaged: true, enableCompileCache })
    rmSync(cacheDir)
    // Packaged build with foreign arch, foreign node version, and a matching-prefix regular file
    mkdirSync(join(cacheDir, `${process.version}-foreignarch-12345678`), { recursive: true })
    mkdirSync(join(cacheDir, `v0.0.0-${process.arch}-12345678`), { recursive: true })
    writeFileSync(join(cacheDir, `${process.version}-${process.arch}-file`), '')
    runShimBanner({ mainDir, isPackaged: true, enableCompileCache })

    expect(calls).toEqual([])
  })

  it('enables portable cache in generation mode and on launch with a matching runtime tag', () => {
    const { mainDir, cacheDir } = makeTempAppTree()
    const calls: unknown[] = []
    const enableCompileCache = (opts: unknown) => calls.push(opts)

    // Generation mode runs even before the cache directory exists.
    runShimBanner({
      mainDir,
      isPackaged: true,
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
      enableCompileCache
    })
    expect(calls).toEqual([{ directory: cacheDir, portable: true }])

    // Normal launch refuses a writable cache dir on POSIX (protects signed bundles from mutation)
    // and enables once both cacheDir and the matching tag dir are read-only.
    calls.length = 0
    const tagDir = join(cacheDir, `${process.version}-${process.arch}-540de6a9`)
    mkdirSync(tagDir, { recursive: true })
    if (process.platform !== 'win32') {
      runShimBanner({ mainDir, isPackaged: true, enableCompileCache })
      expect(calls).toEqual([])
      markReadOnly(tagDir)
      runShimBanner({ mainDir, isPackaged: true, enableCompileCache })
      expect(calls).toEqual([])
      markReadOnly(cacheDir)
    }
    runShimBanner({ mainDir, isPackaged: true, enableCompileCache })
    expect(calls).toEqual([{ directory: cacheDir, portable: true }])
  })

  it('fails open when enableCompileCache throws', () => {
    const { mainDir, cacheDir } = makeTempAppTree()
    const tagDir = join(cacheDir, `${process.version}-${process.arch}-540de6a9`)
    mkdirSync(tagDir, { recursive: true })
    markReadOnly(tagDir)
    markReadOnly(cacheDir)
    expect(() =>
      runShimBanner({
        mainDir,
        isPackaged: true,
        enableCompileCache: () => {
          throw new Error('EACCES')
        }
      })
    ).not.toThrow()
  })

  it('enables per-user cache on darwin and skips env overrides or unsafe versions', () => {
    const { root, mainDir } = makeTempAppTree()
    const homeDir = join(root, 'home')
    const calls: unknown[] = []
    const enableCompileCache = (opts: unknown) => calls.push(opts)

    runShimBanner({
      mainDir,
      isPackaged: true,
      platform: 'darwin',
      homeDir,
      version: '1.4.288',
      enableCompileCache
    })
    expect(calls).toEqual([
      { directory: join(resolveMacMainCompileCacheRoot(homeDir), '1.4.288'), portable: true }
    ])

    calls.length = 0
    for (const bad of [
      { env: { NODE_COMPILE_CACHE: '/tmp/custom' }, version: '1.4.288' },
      { env: {}, version: '../escape' },
      { env: {}, version: '..' },
      { env: {}, version: '' }
    ]) {
      runShimBanner({
        mainDir,
        isPackaged: true,
        platform: 'darwin',
        homeDir,
        version: bad.version,
        env: bad.env,
        enableCompileCache
      })
    }
    expect(calls).toEqual([])
  })
})

describe('pruneStaleMacMainCompileCaches', () => {
  it('prunes only expired versions, preserves concurrent active versions, and never deletes outside Topo cache root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'topo-mac-compile-cache-'))
    tempDirs.push(root)
    const homeDir = join(root, 'home')
    const cacheRoot = resolveMacMainCompileCacheRoot(homeDir)
    const outsideDir = join(root, 'outside-keep')
    const siblingAppDir = join(homeDir, 'Library', 'Caches', 'com.brandonhsz.topo', 'ShipIt')
    mkdirSync(join(cacheRoot, '1.4.287'), { recursive: true })
    mkdirSync(join(cacheRoot, '1.4.288'), { recursive: true })
    mkdirSync(join(cacheRoot, '1.4.289'), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(siblingAppDir, { recursive: true })
    writeFileSync(join(cacheRoot, '1.4.287', 'deadbeef'), 'old')
    writeFileSync(join(cacheRoot, '1.4.288', 'cafebabe'), 'current')
    writeFileSync(join(cacheRoot, '1.4.289', 'feedface'), 'concurrent')
    writeFileSync(join(outsideDir, 'precious.txt'), 'keep')
    writeFileSync(join(siblingAppDir, 'update.zip'), 'keep')
    if (process.platform !== 'win32') {
      symlinkSync(outsideDir, join(cacheRoot, '1.4.286-link'))
    }

    // Concurrent builds (1.4.288 and 1.4.289) running within the grace window preserve each other.
    const nowMs = Date.now()
    const eightDaysLaterMs = nowMs + 8 * 24 * 60 * 60 * 1000
    await pruneStaleMacMainCompileCaches({ homeDir, currentVersion: '1.4.288', nowMs })
    await pruneStaleMacMainCompileCaches({ homeDir, currentVersion: '1.4.289', nowMs })
    expect(existsSync(join(cacheRoot, '1.4.288', 'cafebabe'))).toBe(true)
    expect(existsSync(join(cacheRoot, '1.4.289', 'feedface'))).toBe(true)

    // After the grace window expires, unused versions and symlinks are pruned while current stays.
    await pruneStaleMacMainCompileCaches({
      homeDir,
      currentVersion: '1.4.288',
      nowMs: eightDaysLaterMs
    })

    expect(existsSync(join(cacheRoot, '1.4.288', 'cafebabe'))).toBe(true)
    expect(existsSync(join(cacheRoot, '1.4.287'))).toBe(false)
    expect(existsSync(join(cacheRoot, '1.4.289'))).toBe(false)
    expect(existsSync(join(cacheRoot, '1.4.286-link'))).toBe(false)
    expect(existsSync(join(outsideDir, 'precious.txt'))).toBe(true)
    expect(existsSync(join(siblingAppDir, 'update.zip'))).toBe(true)

    // The active-version lutimes refresh keeps 1.4.288 alive when another version runs a day later.
    await pruneStaleMacMainCompileCaches({
      homeDir,
      currentVersion: '1.4.290',
      nowMs: eightDaysLaterMs + 24 * 60 * 60 * 1000
    })
    expect(existsSync(join(cacheRoot, '1.4.288', 'cafebabe'))).toBe(true)

    // Refuses to follow a symlinked cache root pointing outside Topo's cache folder.
    if (process.platform !== 'win32') {
      const symlinkHome = join(root, 'symlink-home')
      const symlinkAppDir = join(symlinkHome, 'Library', 'Caches', 'com.brandonhsz.topo')
      mkdirSync(symlinkAppDir, { recursive: true })
      symlinkSync(outsideDir, join(symlinkAppDir, MAIN_COMPILE_CACHE_DIRNAME))
      await pruneStaleMacMainCompileCaches({
        homeDir: symlinkHome,
        currentVersion: '1.4.288',
        nowMs: eightDaysLaterMs
      })
      expect(existsSync(join(outsideDir, 'precious.txt'))).toBe(true)
    }
  })

  it('schedules prune on packaged darwin and fires via fallback when no window appears', async () => {
    vi.useFakeTimers()
    expect(scheduleMacMainCompileCachePrune({ platform: 'linux', isPackaged: true })).toBe(false)
    expect(scheduleMacMainCompileCachePrune({ platform: 'darwin', isPackaged: false })).toBe(false)
    expect(
      scheduleMacMainCompileCachePrune({
        platform: 'darwin',
        isPackaged: true,
        env: { NODE_COMPILE_CACHE: '/tmp/custom' }
      })
    ).toBe(false)

    let pruned = 0
    const scheduled = scheduleMacMainCompileCachePrune({
      platform: 'darwin',
      isPackaged: true,
      env: {},
      fallbackMs: 50,
      prune: async () => {
        pruned += 1
      }
    })
    expect(scheduled).toBe(true)
    vi.advanceTimersByTime(50)
    await vi.runAllTimersAsync()
    expect(pruned).toBe(1)
  })
})

describe('generateMainCompileCache', () => {
  it('loads every main-lazy chunk in sorted order, flushes, and writes .ready', async () => {
    const { mainDir, cacheDir } = makeTempAppTree()
    const activeDir = join(cacheDir, `${process.version}-${process.arch}-540de6a9`)
    mkdirSync(activeDir, { recursive: true })
    const chunksDir = join(mainDir, 'chunks')
    writeFileSync(join(chunksDir, 'main-lazy-zeta.js'), '')
    writeFileSync(join(chunksDir, 'main-lazy-alpha.js'), '')
    writeFileSync(join(chunksDir, 'main-startup-abc.js'), '')
    writeFileSync(join(chunksDir, 'node-core-abc.js'), '')

    const events: string[] = []
    const count = await generateMainCompileCache({
      mainDir,
      api: {
        getCompileCacheDir: () => activeDir,
        flushCompileCache: () => {
          events.push('flush')
          writeFileSync(join(activeDir, '575cbe25'), 'cache data')
        }
      },
      prepareLazyLoad: () => events.push('v8-flags'),
      loadChunk: (filePath) => events.push(`load:${filePath}`)
    })

    expect(count).toBe(2)
    expect(events).toEqual([
      'v8-flags',
      `load:${join(chunksDir, 'main-lazy-alpha.js')}`,
      `load:${join(chunksDir, 'main-lazy-zeta.js')}`,
      'flush'
    ])
    expect(readFileSync(join(cacheDir, MAIN_COMPILE_CACHE_READY_MARKER), 'utf8')).toBe('')
  })

  it('rejects without writing .ready when the active cache directory stays empty', async () => {
    const { mainDir, cacheDir } = makeTempAppTree()
    const activeDir = join(cacheDir, `${process.version}-${process.arch}-540de6a9`)
    mkdirSync(activeDir, { recursive: true })
    writeFileSync(join(mainDir, 'chunks', 'main-lazy-alpha.js'), '')

    await expect(
      generateMainCompileCache({
        mainDir,
        api: { getCompileCacheDir: () => activeDir, flushCompileCache: () => {} },
        prepareLazyLoad: () => {},
        loadChunk: () => {}
      })
    ).rejects.toThrow('Compile cache flush produced no cache files')
    expect(existsSync(join(cacheDir, MAIN_COMPILE_CACHE_READY_MARKER))).toBe(false)
  })

  it('rejects when compile cache is inactive or pointed outside the packaged cache dir', async () => {
    const { root, mainDir } = makeTempAppTree()
    const siblingDir = join(root, `${MAIN_COMPILE_CACHE_DIRNAME}-other`, 'v24-x64-12345678')
    await expect(
      generateMainCompileCache({
        mainDir,
        api: { getCompileCacheDir: () => undefined, flushCompileCache: () => {} }
      })
    ).rejects.toThrow(resolvePackagedMainCompileCacheDir(mainDir))
    await expect(
      generateMainCompileCache({
        mainDir,
        api: { getCompileCacheDir: () => siblingDir, flushCompileCache: () => {} }
      })
    ).rejects.toThrow(siblingDir)
  })
})

describe('runMainCompileCacheGenerationPreflight', () => {
  it('is inert unless packaged and TOPO_GENERATE_COMPILE_CACHE=1', () => {
    const { mainDir } = makeTempAppTree()
    expect(runMainCompileCacheGenerationPreflight(mainDir, { env: {}, isPackaged: true })).toBe(
      false
    )
    expect(
      runMainCompileCacheGenerationPreflight(mainDir, {
        env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
        isPackaged: false
      })
    ).toBe(false)
  })

  it('exits non-zero once if app ready never arrives (missed-event timeout)', async () => {
    vi.useFakeTimers()
    const { mainDir } = makeTempAppTree()
    const exits: number[] = []
    let resolveReady!: () => void
    const whenReady = () =>
      new Promise<void>((resolve) => {
        resolveReady = resolve
      })

    const active = runMainCompileCacheGenerationPreflight(mainDir, {
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
      isPackaged: true,
      platform: 'linux',
      whenReady,
      exit: (code) => exits.push(code),
      hideDock: () => {},
      timeoutMs: 500,
      generate: async () => 1
    })

    expect(active).toBe(true)
    vi.advanceTimersByTime(500)
    expect(exits).toEqual([1])

    // Late resolution after timeout must not exit a second time.
    resolveReady()
    await Promise.resolve()
    await Promise.resolve()
    expect(exits).toEqual([1])
  })

  it('waits as long as the build script passed before giving up', () => {
    vi.useFakeTimers()
    const { mainDir } = makeTempAppTree()
    const exits: number[] = []
    runMainCompileCacheGenerationPreflight(mainDir, {
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1', TOPO_COMPILE_CACHE_TIMEOUT_MS: '90000' },
      isPackaged: true,
      platform: 'linux',
      whenReady: () => new Promise<void>(() => {}),
      exit: (code) => exits.push(code),
      hideDock: () => {},
      generate: async () => 1
    })

    vi.advanceTimersByTime(60_000)
    expect(exits).toEqual([])
    vi.advanceTimersByTime(30_000)
    expect(exits).toEqual([1])
  })

  it('exits 0 on success and 1 on generation failure', async () => {
    const { mainDir } = makeTempAppTree()
    const okExits: number[] = []
    runMainCompileCacheGenerationPreflight(mainDir, {
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
      isPackaged: true,
      platform: 'linux',
      whenReady: () => Promise.resolve(),
      exit: (code) => okExits.push(code),
      hideDock: () => {},
      generate: async () => 3
    })
    await vi.waitFor(() => expect(okExits).toEqual([0]))

    const failExits: number[] = []
    runMainCompileCacheGenerationPreflight(mainDir, {
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
      isPackaged: true,
      platform: 'linux',
      whenReady: () => Promise.resolve(),
      exit: (code) => failExits.push(code),
      hideDock: () => {},
      generate: async () => {
        throw new Error('boom')
      }
    })
    await vi.waitFor(() => expect(failExits).toEqual([1]))
  })
})
