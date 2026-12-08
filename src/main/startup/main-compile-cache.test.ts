import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainCompileCacheEnableBanner } from '../../../config/build-plugins/main-cjs-entry-shim'
import {
  generateMainCompileCache,
  MAIN_COMPILE_CACHE_DIRNAME,
  MAIN_COMPILE_CACHE_GENERATE_ENV,
  MAIN_COMPILE_CACHE_READY_MARKER,
  resolvePackagedMainCompileCacheDir,
  runMainCompileCacheGenerationPreflight
} from './main-compile-cache'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    whenReady: () => Promise.resolve(),
    exit: () => {},
    dock: { hide: () => {} }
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
  const root = mkdtempSync(join(tmpdir(), 'orca-compile-cache-'))
  tempDirs.push(root)
  const mainDir = join(root, 'app.asar', 'out', 'main')
  mkdirSync(join(mainDir, 'chunks'), { recursive: true })
  return { root, mainDir, cacheDir: join(root, MAIN_COMPILE_CACHE_DIRNAME) }
}

function runShimBanner(options: {
  mainDir: string
  isPackaged: boolean
  env?: Record<string, string | undefined>
  enableCompileCache: (opts: unknown) => unknown
}): void {
  const prevGenerate = process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
  if (options.env && MAIN_COMPILE_CACHE_GENERATE_ENV in options.env) {
    const val = options.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
    if (val === undefined) {
      delete process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
    } else {
      process.env[MAIN_COMPILE_CACHE_GENERATE_ENV] = val
    }
  } else {
    delete process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
  }
  const fakeRequire = (id: string): unknown => {
    if (id === 'electron') {
      return { app: { isPackaged: options.isPackaged } }
    }
    if (id === 'node:module') {
      return { enableCompileCache: options.enableCompileCache }
    }
    return require(id)
  }
  try {
    const fn = new Function('require', '__dirname', createMainCompileCacheEnableBanner())
    fn(fakeRequire, options.mainDir)
  } finally {
    if (prevGenerate === undefined) {
      delete process.env[MAIN_COMPILE_CACHE_GENERATE_ENV]
    } else {
      process.env[MAIN_COMPILE_CACHE_GENERATE_ENV] = prevGenerate
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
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
          writeFileSync(join(activeDir, '1234abcd'), 'cache data')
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
  it('is inert unless packaged and ORCA_GENERATE_COMPILE_CACHE=1', () => {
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

  it('exits 0 on success and 1 on generation failure', async () => {
    const { mainDir } = makeTempAppTree()
    const okExits: number[] = []
    runMainCompileCacheGenerationPreflight(mainDir, {
      env: { [MAIN_COMPILE_CACHE_GENERATE_ENV]: '1' },
      isPackaged: true,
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
