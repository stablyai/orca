import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMainCompileCacheEnableBanner } from '../../../config/build-plugins/main-cjs-entry-shim'
import {
  createInheritedOrcaIdentityDropBanner,
  runsInheritedOrcaIdentityDropFirst
} from '../../../config/build-plugins/inherited-orca-identity-banner'
import {
  pruneOldMainCompileCacheVersions,
  resolveMainCompileCacheDirectory,
  scheduleMainCompileCacheMaintenance
} from './main-compile-cache'

const electronApp = new EventEmitter()

vi.mock('electron', () => ({ app: electronApp }))
vi.mock('../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function runShimBanner(options: {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  homeDir: string
  isPackaged: boolean
  version: string
  enableCompileCache: (opts: { directory: string; portable: boolean }) => unknown
}): void {
  const pathMod = options.platform === 'win32' ? win32 : posix
  const fakeRequire = (id: string): unknown => {
    if (id === 'electron') {
      return {
        app: {
          isPackaged: options.isPackaged,
          getVersion: () => options.version
        }
      }
    }
    if (id === 'node:module') {
      return { enableCompileCache: options.enableCompileCache }
    }
    if (id === 'node:os') {
      return { homedir: () => options.homeDir }
    }
    if (id === 'node:path') {
      return pathMod
    }
    throw new Error(`Unexpected require(${id})`)
  }
  const fakeProcess = { platform: options.platform, env: options.env }
  const runner = new Function('require', 'process', createMainCompileCacheEnableBanner())
  runner(fakeRequire, fakeProcess)
}

describe('main compile cache paths and shim', () => {
  it('resolves per-user OS cache folders identically in helper and shim', () => {
    const cases: {
      platform: NodeJS.Platform
      env: NodeJS.ProcessEnv
      homeDir: string
      version: string
      expected: string
    }[] = [
      {
        platform: 'darwin',
        env: { HOME: '/Users/alice' },
        homeDir: '/Users/fallback',
        version: '1.4.292',
        expected: '/Users/alice/Library/Caches/Orca/node-compile-cache/1.4.292'
      },
      {
        platform: 'linux',
        env: { HOME: '/home/alice', XDG_CACHE_HOME: '/var/tmp/xdg-cache' },
        homeDir: '/home/fallback',
        version: '1.4.292',
        expected: '/var/tmp/xdg-cache/orca/node-compile-cache/1.4.292'
      },
      {
        platform: 'linux',
        env: { HOME: '/home/alice', XDG_CACHE_HOME: 'relative/cache' },
        homeDir: '/home/fallback',
        version: '1.4.292',
        expected: '/home/alice/.cache/orca/node-compile-cache/1.4.292'
      },
      {
        platform: 'win32',
        env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', USERPROFILE: 'C:\\Users\\alice' },
        homeDir: 'C:\\Users\\fallback',
        version: '1.4.292',
        expected: 'C:\\Users\\alice\\AppData\\Local\\Orca\\node-compile-cache\\1.4.292'
      },
      {
        platform: 'win32',
        env: { LOCALAPPDATA: 'relative\\local', USERPROFILE: 'C:\\Users\\alice' },
        homeDir: 'C:\\Users\\fallback',
        version: '1.4.292',
        expected: 'C:\\Users\\alice\\AppData\\Local\\Orca\\node-compile-cache\\1.4.292'
      }
    ]

    for (const c of cases) {
      expect(
        resolveMainCompileCacheDirectory(c.version, {
          platform: c.platform,
          env: c.env,
          homeDir: c.homeDir
        })
      ).toBe(c.expected)

      const calls: { directory: string; portable: boolean }[] = []
      runShimBanner({
        platform: c.platform,
        env: c.env,
        homeDir: c.homeDir,
        isPackaged: true,
        version: c.version,
        enableCompileCache: (opts) => calls.push(opts)
      })
      expect(calls).toEqual([{ directory: c.expected, portable: true }])
    }
  })

  it('rejects traversal versions, skips unpackaged runs, swallows errors, and preserves identity-drop-first', () => {
    expect(
      resolveMainCompileCacheDirectory('../escape', { platform: 'linux', env: { HOME: '/home/a' } })
    ).toBeNull()
    expect(
      resolveMainCompileCacheDirectory('1.0/bad', { platform: 'linux', env: { HOME: '/home/a' } })
    ).toBeNull()
    expect(
      resolveMainCompileCacheDirectory('1.4.292', {
        platform: 'linux',
        env: {},
        homeDir: ''
      })
    ).toBeNull()

    const unpackagedCalls: unknown[] = []
    runShimBanner({
      platform: 'darwin',
      env: { HOME: '/Users/alice' },
      homeDir: '/Users/alice',
      isPackaged: false,
      version: '1.4.292',
      enableCompileCache: (opts) => unpackagedCalls.push(opts)
    })
    expect(unpackagedCalls).toEqual([])

    expect(() =>
      runShimBanner({
        platform: 'darwin',
        env: { HOME: '/Users/alice' },
        homeDir: '/Users/alice',
        isPackaged: true,
        version: '1.4.292',
        enableCompileCache: () => {
          throw new Error('EACCES')
        }
      })
    ).not.toThrow()

    const combined = `${createInheritedOrcaIdentityDropBanner()}${createMainCompileCacheEnableBanner()}module.exports = require('./main-runtime.js')\n`
    expect(runsInheritedOrcaIdentityDropFirst(combined)).toBe(true)
  })
})

describe('pruneOldMainCompileCacheVersions', () => {
  it('removes sibling version directories while preserving the current version and non-directories', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-compile-cache-'))
    tempDirs.push(base)
    const rootDir = join(base, 'node-compile-cache')
    const externalDir = join(base, 'outside')
    await mkdir(join(rootDir, '1.4.290'), { recursive: true })
    await mkdir(join(rootDir, '1.4.291'), { recursive: true })
    await mkdir(join(rootDir, '1.4.292'), { recursive: true })
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(rootDir, '1.4.290', 'entry.cache'), 'old')
    await writeFile(join(rootDir, '1.4.292', 'entry.cache'), 'current')
    await writeFile(join(rootDir, 'stray-file'), 'keep')
    await symlink(externalDir, join(rootDir, 'linked-version'))

    await pruneOldMainCompileCacheVersions('1.4.292', { rootDir })

    const remaining = (await readdir(rootDir)).sort()
    expect(remaining).toEqual(['1.4.292', 'linked-version', 'stray-file'])
    expect(await readdir(externalDir)).toEqual([])
  })
})

describe('scheduleMainCompileCacheMaintenance', () => {
  beforeEach(() => {
    vi.resetModules()
    electronApp.removeAllListeners()
  })

  it('flushes and prunes via fallback timer when ready-to-show never fires (missed event)', async () => {
    vi.useFakeTimers()
    const { runAfterFirstWindowShown } = await import('./main-window/first-window-deferral')
    const events: string[] = []
    scheduleMainCompileCacheMaintenance({
      isPackaged: true,
      version: '1.4.292',
      afterFirstWindowShown: runAfterFirstWindowShown,
      api: { flushCompileCache: () => events.push('flush') },
      prune: async (v) => {
        events.push(`prune:${v}`)
      },
      fallbackMs: 50
    })

    await vi.advanceTimersByTimeAsync(49)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(2)
    expect(events).toEqual(['flush', 'prune:1.4.292'])
  })

  it('flushes and prunes once after ready-to-show even if flush throws', async () => {
    const { runAfterFirstWindowShown } = await import('./main-window/first-window-deferral')
    const events: string[] = []
    scheduleMainCompileCacheMaintenance({
      isPackaged: true,
      version: '1.4.292',
      afterFirstWindowShown: runAfterFirstWindowShown,
      api: {
        flushCompileCache: () => {
          events.push('flush-throw')
          throw new Error('corrupt')
        }
      },
      prune: async (v) => {
        events.push(`prune:${v}`)
      },
      fallbackMs: 60_000
    })
    const win = Object.assign(new EventEmitter(), { webContents: {} })
    electronApp.emit('browser-window-created', {}, win)
    win.emit('ready-to-show')

    await vi.waitFor(() => expect(events).toEqual(['flush-throw', 'prune:1.4.292']))
  })
})
