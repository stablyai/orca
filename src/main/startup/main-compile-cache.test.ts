import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAIN_COMPILE_CACHE_DIRNAME,
  pruneStaleMacMainCompileCaches,
  resolveMacMainCompileCacheRoot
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

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, Symbol.for('orca.mainCompileCacheBuild'))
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

describe('pruneStaleMacMainCompileCaches', () => {
  it('prunes only expired versions, preserves concurrent active versions, and never deletes outside Orca cache root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-mac-compile-cache-'))
    tempDirs.push(root)
    const homeDir = join(root, 'home')
    const cacheRoot = resolveMacMainCompileCacheRoot(homeDir)
    const outsideDir = join(root, 'outside-keep')
    const siblingAppDir = join(homeDir, 'Library', 'Caches', 'com.stablyai.orca', 'ShipIt')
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
    // ast-grep-ignore: test-no-wall-clock -- real file times are compared with it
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

    // Refuses to follow a symlinked cache root pointing outside Orca's cache folder.
    if (process.platform !== 'win32') {
      const symlinkHome = join(root, 'symlink-home')
      const symlinkAppDir = join(symlinkHome, 'Library', 'Caches', 'com.stablyai.orca')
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
})
