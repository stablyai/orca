import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  appImageCacheKeyFromStats,
  appImageNamespaceKey
} from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import type { WorkerEntryLayout } from '../../worker-threads/worker-thread-entry-path'
import {
  ORCA_APPIMAGE_APP_VERSION_ENV,
  ORCA_APPIMAGE_GENERATION_ROOT_ENV,
  ORCA_APPIMAGE_SOURCE_PATH_ENV,
  appImageHostBindingEnv,
  resolveRustPtyHostAppImageContext,
  resolveRustPtyHostBinaryCandidates,
  rustPtyHostCandidates,
  type RustPtyHostAppImageLookup
} from './rust-pty-binary-path'

const ENV_KEYS = [
  'XDG_CACHE_HOME',
  'APPIMAGE',
  'APPDIR',
  'ORCA_APPIMAGE_SOURCE_PATH',
  'ORCA_APPIMAGE_GENERATION_ROOT',
  'ORCA_APPIMAGE_APP_VERSION',
  'ORCA_TERMINAL_HOST_BIN',
  'ORCA_USE_RUST_PTY_HOST'
] as const
const savedEnv = new Map<string, string | undefined>()
const tempRoots: string[] = []

for (const key of ENV_KEYS) {
  savedEnv.set(key, process.env[key])
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function normalizePath(path: string): string {
  return resolve(path).replaceAll('\\', '/')
}

type AppImageFixture = {
  root: string
  mountRoot: string
  execPath: string
  cacheRootPath: string
  appImagePath: string
  layout: WorkerEntryLayout
}

function createFixture(): AppImageFixture {
  const root = mkdtempSync(join(tmpdir(), 'orca-rust-pty-appimage-')).replaceAll('\\', '/')
  tempRoots.push(root)
  const mountRoot = `${root}/.mount_orca-Test01`
  const appImagePath = `${root}/orca-linux.AppImage`
  writeFileSync(appImagePath, 'appimage payload v1')
  for (const key of ENV_KEYS) {
    delete process.env[key]
  }
  return {
    root,
    mountRoot,
    execPath: `${mountRoot}/orca-ide`,
    cacheRootPath: `${root}/cache/orca/appimage`,
    appImagePath,
    layout: {
      isPackaged: true,
      resourcesPath: `${mountRoot}/resources`,
      moduleDir: `${mountRoot}/resources/app.asar.unpacked/out/main`
    }
  }
}

function generationRootAt(cacheRootPath: string, appImagePath: string): string {
  const stats = lstatSync(appImagePath)
  return join(
    resolve(cacheRootPath),
    appImageNamespaceKey(appImagePath),
    appImageCacheKeyFromStats(stats)
  )
}

function publishGeneration(
  generationRoot: string,
  version: string,
  options: { launcher?: boolean; host?: boolean } = {}
): void {
  const { launcher = true, host = true } = options
  mkdirSync(join(generationRoot, 'resources', 'bin'), { recursive: true })
  mkdirSync(join(generationRoot, 'resources', 'app.asar.unpacked', 'out'), { recursive: true })
  if (host) {
    const hostPath = join(generationRoot, 'resources', 'bin', 'orca-terminal-host')
    writeFileSync(hostPath, '#!/bin/sh\n')
    if (process.platform !== 'win32') {
      chmodSync(hostPath, 0o755)
    }
  }
  if (launcher) {
    const launcherPath = join(generationRoot, 'resources', 'bin', 'orca-ide')
    writeFileSync(launcherPath, '#!/bin/sh\n')
    // Windows has no executable bits; fs.access X_OK falls back to existence there.
    if (process.platform !== 'win32') {
      chmodSync(launcherPath, 0o755)
    }
  }
  writeFileSync(
    join(generationRoot, 'resources', 'app.asar.unpacked', 'out', 'package.json'),
    JSON.stringify({ version })
  )
}

function hostPathOf(generationRoot: string): string {
  return normalizePath(join(generationRoot, 'resources', 'bin', 'orca-terminal-host'))
}

function boundEnv(
  generationRoot: string,
  sourcePath: string,
  version = '1.4.316'
): NodeJS.ProcessEnv {
  return {
    [ORCA_APPIMAGE_SOURCE_PATH_ENV]: sourcePath,
    [ORCA_APPIMAGE_GENERATION_ROOT_ENV]: generationRoot,
    [ORCA_APPIMAGE_APP_VERSION_ENV]: version
  }
}

function linuxLookup(fixture: AppImageFixture, env: NodeJS.ProcessEnv): RustPtyHostAppImageLookup {
  return {
    platform: 'linux',
    execPath: fixture.execPath,
    env,
    cacheRootPath: fixture.cacheRootPath
  }
}

describe('rustPtyHostCandidates on Linux AppImage', () => {
  it('waits for the bound generation to publish, then keeps it after the AppImage is replaced', async () => {
    const fixture = createFixture()
    const generationA = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    const lookup = linuxLookup(fixture, boundEnv(generationA, fixture.appImagePath))

    // Late publication: the generation named at launch is not on disk yet.
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])
    const beforePublish = await resolveRustPtyHostAppImageContext(lookup)
    expect(beforePublish).toEqual({ candidates: [], appImageContext: true })
    expect(
      rustPtyHostCandidates(fixture.layout, beforePublish).some((candidate) =>
        normalizePath(candidate).startsWith(normalizePath(fixture.mountRoot))
      )
    ).toBe(false)

    publishGeneration(generationA, '1.4.316')
    const found = await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)
    expect(found.map(normalizePath)).toEqual([hostPathOf(generationA)])

    // An update replaces the AppImage at the same path while the daemon stays bound to generation A.
    writeFileSync(fixture.appImagePath, 'appimage payload v2 - replaced by an update')
    const generationB = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    expect(normalizePath(generationB)).not.toBe(normalizePath(generationA))
    publishGeneration(generationB, '1.4.316')
    expect(
      (await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).map(normalizePath)
    ).toEqual([hostPathOf(generationA)])

    // A fresh launch binds the replacement's generation.
    const freshBinding = await appImageHostBindingEnv(
      { appImagePath: fixture.appImagePath, appVersion: '1.4.316' },
      {
        platform: 'linux',
        execPath: fixture.execPath,
        env: {},
        cacheRootPath: fixture.cacheRootPath
      }
    )
    expect(normalizePath(freshBinding[ORCA_APPIMAGE_GENERATION_ROOT_ENV] ?? '')).toBe(
      normalizePath(generationB)
    )

    // Removing the bound copy never falls back to the replacement's generation.
    rmSync(generationA, { recursive: true, force: true })
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])
  })

  it('never falls through to another generation when the bound generation is unusable', async () => {
    const fixture = createFixture()
    const generationA = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    writeFileSync(fixture.appImagePath, 'appimage payload v2 - replaced by an update')
    const generationB = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    publishGeneration(generationB, '1.4.316')
    const lookup = linuxLookup(fixture, boundEnv(generationA, fixture.appImagePath))

    // Missing copy.
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])

    // Published copy without the payload launcher (incomplete extraction).
    publishGeneration(generationA, '1.4.316', { launcher: false })
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])

    // Published copy stamped for another release.
    publishGeneration(generationA, '1.4.315')
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])

    // Published copy from another AppImage's namespace.
    publishGeneration(generationA, '1.4.316')
    const otherAppImage = join(fixture.root, 'other').replaceAll('\\', '/')
    mkdirSync(otherAppImage, { recursive: true })
    writeFileSync(join(otherAppImage, 'orca-linux.AppImage'), 'another appimage payload')
    const mismatched = linuxLookup(
      fixture,
      boundEnv(generationA, `${otherAppImage}/orca-linux.AppImage`)
    )
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, mismatched)).toEqual([])

    // A partial binding is never trusted.
    const partial = linuxLookup(fixture, {
      [ORCA_APPIMAGE_APP_VERSION_ENV]: '1.4.316'
    })
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, partial)).toEqual([])
    expect(await resolveRustPtyHostAppImageContext(partial)).toEqual({
      candidates: [],
      appImageContext: true
    })
  })

  it('derives the generation from APPIMAGE with the version stamp when no launch binding exists', async () => {
    const fixture = createFixture()
    const generation = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    publishGeneration(generation, '1.4.316')
    const lookup = linuxLookup(fixture, { APPIMAGE: fixture.appImagePath })
    lookup.expectedVersion = '1.4.316'

    expect(
      (await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).map(normalizePath)
    ).toEqual([hostPathOf(generation)])

    // A generation stamped for another release is not used.
    lookup.expectedVersion = '1.4.315'
    expect(await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).toEqual([])

    // Without an override the expected version comes from the app environment.
    publishGeneration(generation, getAppEnvironment().getVersion())
    delete lookup.expectedVersion
    expect(
      (await resolveRustPtyHostBinaryCandidates(fixture.layout, lookup)).map(normalizePath)
    ).toEqual([hostPathOf(generation)])
  })

  it('ignores AppImage bindings inherited by a process that is not running from an AppImage', async () => {
    const fixture = createFixture()
    const generation = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    publishGeneration(generation, '1.4.316')
    const plainRoot = `${fixture.root}/install`
    const layout: WorkerEntryLayout = {
      isPackaged: true,
      resourcesPath: `${plainRoot}/resources`,
      moduleDir: `${plainRoot}/resources/app.asar.unpacked/out/main`
    }
    const lookup: RustPtyHostAppImageLookup = {
      platform: 'linux',
      execPath: `${plainRoot}/orca-ide`,
      env: {
        ...boundEnv(generation, fixture.appImagePath),
        APPIMAGE: fixture.appImagePath
      },
      cacheRootPath: fixture.cacheRootPath
    }

    expect(await resolveRustPtyHostAppImageContext(lookup)).toEqual({
      candidates: [],
      appImageContext: false
    })
    expect(await resolveRustPtyHostBinaryCandidates(layout, lookup)).toEqual([])

    // Non-Linux platforms never use AppImage env either.
    expect(await resolveRustPtyHostAppImageContext({ ...lookup, platform: 'darwin' })).toEqual({
      candidates: [],
      appImageContext: false
    })
  })
})

describe('appImageHostBindingEnv', () => {
  it('binds the AppImage source, resolved generation root and app version on Linux', async () => {
    const fixture = createFixture()
    const generation = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)

    const env = await appImageHostBindingEnv(
      { appImagePath: fixture.appImagePath, appVersion: ' 1.4.316 ' },
      {
        platform: 'linux',
        execPath: fixture.execPath,
        env: {},
        cacheRootPath: fixture.cacheRootPath
      }
    )

    expect(normalizePath(env[ORCA_APPIMAGE_SOURCE_PATH_ENV] ?? '')).toBe(
      normalizePath(fixture.appImagePath)
    )
    expect(normalizePath(env[ORCA_APPIMAGE_GENERATION_ROOT_ENV] ?? '')).toBe(
      normalizePath(generation)
    )
    expect(env[ORCA_APPIMAGE_APP_VERSION_ENV]).toBe('1.4.316')
  })

  it('derives the binding from APPIMAGE and the app version when exec runs from an AppImage copy', async () => {
    const fixture = createFixture()
    const generation = generationRootAt(fixture.cacheRootPath, fixture.appImagePath)
    const extractExecPath = `${fixture.root}/appimage_extracted_abc123/orca-ide`

    const env = await appImageHostBindingEnv(undefined, {
      platform: 'linux',
      execPath: extractExecPath,
      env: { APPIMAGE: fixture.appImagePath },
      cacheRootPath: fixture.cacheRootPath
    })

    expect(normalizePath(env[ORCA_APPIMAGE_SOURCE_PATH_ENV] ?? '')).toBe(
      normalizePath(fixture.appImagePath)
    )
    expect(normalizePath(env[ORCA_APPIMAGE_GENERATION_ROOT_ENV] ?? '')).toBe(
      normalizePath(generation)
    )
    expect(env[ORCA_APPIMAGE_APP_VERSION_ENV]).toBe(getAppEnvironment().getVersion())
  })

  it('resolves the generation under XDG_CACHE_HOME when no cache root is passed', async () => {
    const fixture = createFixture()
    const xdgCacheHome = `${fixture.root}/xdg-cache`
    process.env.XDG_CACHE_HOME = xdgCacheHome
    const cacheRootPath = `${xdgCacheHome}/orca/appimage`
    const generation = generationRootAt(cacheRootPath, fixture.appImagePath)

    const env = await appImageHostBindingEnv(
      { appImagePath: fixture.appImagePath, appVersion: '1.4.316' },
      { platform: 'linux', execPath: fixture.execPath, env: {} }
    )

    expect(normalizePath(env[ORCA_APPIMAGE_GENERATION_ROOT_ENV] ?? '')).toBe(
      normalizePath(generation)
    )
  })

  it('returns no binding outside Linux AppImages', async () => {
    const fixture = createFixture()

    expect(
      await appImageHostBindingEnv(
        { appImagePath: fixture.appImagePath, appVersion: '1.4.316' },
        {
          platform: 'win32',
          execPath: fixture.execPath,
          env: {},
          cacheRootPath: fixture.cacheRootPath
        }
      )
    ).toEqual({})
    expect(
      await appImageHostBindingEnv(undefined, {
        platform: 'linux',
        execPath: '/opt/orca/orca-ide',
        env: { APPIMAGE: fixture.appImagePath },
        cacheRootPath: fixture.cacheRootPath
      })
    ).toEqual({})
  })
})
