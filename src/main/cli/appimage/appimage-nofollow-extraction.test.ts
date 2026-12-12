import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAppImageCacheKey } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import { openAppImageDescriptor } from '../../updater/linux-package/appimage-descriptor'
import { openAppImageRuntimeIdentity } from '../../updater/linux-package/appimage-runtime-identity'
import {
  ensureAppImageExtractedRoot,
  isAppImageExtractionComplete,
  runAppImageExtract,
  stageAppImageExtractedRoot
} from './appimage-extracted-root'

const isLinux = process.platform === 'linux'

function listOpenFdsInDir(dir: string): string[] {
  const matches: string[] = []
  for (const entry of readdirSync('/proc/self/fd')) {
    try {
      const target = readlinkSync(`/proc/self/fd/${entry}`)
      if (target.startsWith(dir)) {
        matches.push(`${entry}:${target}`)
      }
    } catch {
      // Entry may close concurrently while enumerating /proc/self/fd.
    }
  }
  return matches
}

function createFakeAppImageScript(filePath: string, payloadMarker: string): void {
  const script = [
    '#!/bin/sh',
    'set -eu',
    'mkdir -p squashfs-root/resources/bin',
    `printf '#!/bin/sh\\necho ${payloadMarker}\\n' > squashfs-root/resources/bin/orca-ide`,
    'chmod +x squashfs-root/resources/bin/orca-ide'
  ].join('\n')
  writeFileSync(filePath, `${script}\n`, { mode: 0o755 })
}

function createFakeAppImageRuntimeFixture(baseDir: string, appImagePath: string) {
  const appDir = join(baseDir, 'mount')
  const resourcesPath = join(appDir, 'resources')
  mkdirSync(resourcesPath, { recursive: true })
  const execPath = join(appDir, 'orca-ide')
  const appRunPath = join(appDir, 'AppRun')
  writeFileSync(execPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(appRunPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(join(resourcesPath, 'package-type'), 'AppImage', 'utf8')
  const header = Buffer.alloc(64)
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(header, 0)
  Buffer.from([0x41, 0x49, 0x02]).copy(header, 8)
  writeFileSync(appImagePath, header, { mode: 0o755 })
  return {
    environment: { APPIMAGE: appImagePath, APPDIR: appDir },
    execPath,
    resourcesPath
  }
}

describe.skipIf(!isLinux)('AppImage no-follow descriptor extraction (#17321)', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-appimage-nofollow-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('extracts a regular AppImage through /proc/self/fd/3 and closes descriptors on success and cache hit', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    createFakeAppImageScript(appImagePath, 'VALID_PAYLOAD')

    const first = await ensureAppImageExtractedRoot({ appImagePath, cacheRootPath })
    expect(first).not.toBeNull()
    expect(isAppImageExtractionComplete(first!)).toBe(true)
    expect(readFileSync(first!.payloadLauncherPath, 'utf8')).toContain('VALID_PAYLOAD')
    expect(listOpenFdsInDir(dir)).toEqual([])

    // Second call hits cache while retaining and closing its descriptor cleanly.
    const second = await ensureAppImageExtractedRoot({ appImagePath, cacheRootPath })
    expect(second?.rootPath).toBe(first!.rootPath)
    expect(listOpenFdsInDir(dir)).toEqual([])
  })

  it('rejects symlinks at validation, extraction, and direct runAppImageExtract via O_NOFOLLOW', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const realTarget = join(dir, 'real.AppImage')
    const evilMarker = join(dir, 'evil-ran')
    const symlinkPath = join(dir, 'Orca.AppImage')

    writeFileSync(
      realTarget,
      `#!/bin/sh\ntouch ${evilMarker}\nmkdir -p squashfs-root/resources/bin\necho evil > squashfs-root/resources/bin/orca-ide\nchmod +x squashfs-root/resources/bin/orca-ide\n`,
      { mode: 0o755 }
    )
    symlinkSync(realTarget, symlinkPath)

    expect(openAppImageDescriptor(symlinkPath)).toBeNull()
    expect(
      await ensureAppImageExtractedRoot({ appImagePath: symlinkPath, cacheRootPath })
    ).toBeNull()
    expect(
      await stageAppImageExtractedRoot({ appImagePath: symlinkPath, cacheRootPath })
    ).toBeNull()
    await expect(runAppImageExtract(symlinkPath, dir, 5_000)).rejects.toThrow(
      /without following symlinks/
    )
    expect(() => lstatSync(evilMarker)).toThrow()
    expect(listOpenFdsInDir(dir)).toEqual([])
  })

  it('blocks symlink and pathname replacement between runtime validation and extraction', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    const evilTarget = join(dir, 'evil.sh')
    const evilMarker = join(dir, 'evil-executed')

    const fixture = createFakeAppImageRuntimeFixture(dir, appImagePath)
    const runtimeIdentity = openAppImageRuntimeIdentity({
      platform: 'linux',
      environment: fixture.environment,
      execPath: fixture.execPath,
      resourcesPath: fixture.resourcesPath
    })
    expect(runtimeIdentity).not.toBeNull()

    writeFileSync(evilTarget, `#!/bin/sh\ntouch ${evilMarker}\n`, { mode: 0o755 })

    try {
      // Replace the validated AppImage path with a symlink before extraction runs.
      unlinkSync(appImagePath)
      symlinkSync(evilTarget, appImagePath)

      const result = await ensureAppImageExtractedRoot({
        appImagePath: runtimeIdentity!.appImagePath,
        appImageDescriptor: runtimeIdentity!.descriptor,
        cacheRootPath
      })
      expect(result).toBeNull()
      expect(() => lstatSync(evilMarker)).toThrow()
    } finally {
      runtimeIdentity!.descriptor.close()
    }
  })

  it('executes only the bound fd and rejects publication on symlink swap during extraction', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    const evilTarget = join(dir, 'evil.sh')
    const evilMarker = join(dir, 'evil-mid-extract')
    const originalRan = join(dir, 'original-ran')

    writeFileSync(
      appImagePath,
      `${[
        '#!/bin/sh',
        'set -eu',
        `touch "${originalRan}"`,
        'mkdir -p squashfs-root/resources/bin',
        'printf "#!/bin/sh\\necho ORIGINAL\\n" > squashfs-root/resources/bin/orca-ide',
        'chmod +x squashfs-root/resources/bin/orca-ide'
      ].join('\n')}\n`,
      { mode: 0o755 }
    )
    writeFileSync(evilTarget, `#!/bin/sh\ntouch "${evilMarker}"\n`, { mode: 0o755 })

    const descriptor = openAppImageDescriptor(appImagePath)
    expect(descriptor).not.toBeNull()
    try {
      const result = await ensureAppImageExtractedRoot({
        appImagePath,
        appImageDescriptor: descriptor!,
        cacheRootPath,
        runExtract: async (path, cwd, timeoutMs, appImageFd) => {
          // Swap pathname to a symlink right before executing the child via appImageFd.
          unlinkSync(path)
          symlinkSync(evilTarget, path)
          await runAppImageExtract(path, cwd, timeoutMs, undefined, appImageFd)
        }
      })
      // The child ran the originally opened fd (never evil), and the after-fence rejected publication.
      expect(() => lstatSync(originalRan)).not.toThrow()
      expect(() => lstatSync(evilMarker)).toThrow()
      expect(result).toBeNull()
    } finally {
      descriptor!.close()
    }
  })

  it('rejects ABA metadata reuse during fresh extraction even when size and mtime are restored', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    const fixedTime = new Date(1_700_000_000_000)
    createFakeAppImageScript(appImagePath, 'MARKER_AAA')
    utimesSync(appImagePath, fixedTime, fixedTime)

    const descriptor = openAppImageDescriptor(appImagePath)
    expect(descriptor).not.toBeNull()

    try {
      const result = await ensureAppImageExtractedRoot({
        appImagePath,
        appImageDescriptor: descriptor!,
        cacheRootPath,
        runExtract: async (path, cwd, timeoutMs, appImageFd) => {
          await runAppImageExtract(path, cwd, timeoutMs, undefined, appImageFd)
          // In-place ABA overwrite: identical byte length and restored mtime, but kernel advances ctime.
          createFakeAppImageScript(path, 'MARKER_BBB')
          utimesSync(path, fixedTime, fixedTime)
        }
      })
      expect(resolveAppImageCacheKey(appImagePath)).toBe(descriptor!.cacheKey)
      expect(result).toBeNull()
    } finally {
      descriptor!.close()
    }
  })

  it('rejects cache-hit ABA reuse even when replacement recreates prior pathname metadata', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    const fixedTime = new Date(1_700_000_000_000)
    createFakeAppImageScript(appImagePath, 'CACHE_V1')
    utimesSync(appImagePath, fixedTime, fixedTime)

    // Populate a complete cached generation for CACHE_V1.
    const seeded = await ensureAppImageExtractedRoot({ appImagePath, cacheRootPath })
    expect(seeded).not.toBeNull()
    expect(isAppImageExtractionComplete(seeded!)).toBe(true)

    const initialStats = lstatSync(appImagePath)
    const descriptor = openAppImageDescriptor(appImagePath)
    expect(descriptor).not.toBeNull()

    try {
      // Mutate the file in place with identical size and restored mtime so pathname dev/ino/size/mtimeMs
      // still maps to the exact same cached generation key — only the retained descriptor's ctimeNs catches it.
      createFakeAppImageScript(appImagePath, 'CACHE_V2')
      utimesSync(appImagePath, fixedTime, fixedTime)

      const afterStats = lstatSync(appImagePath)
      expect(afterStats.dev).toBe(initialStats.dev)
      expect(afterStats.ino).toBe(initialStats.ino)
      expect(afterStats.size).toBe(initialStats.size)
      expect(afterStats.mtimeMs).toBe(initialStats.mtimeMs)
      expect(resolveAppImageCacheKey(appImagePath)).toBe(descriptor!.cacheKey)

      expect(
        await ensureAppImageExtractedRoot({
          appImagePath,
          appImageDescriptor: descriptor!,
          cacheRootPath
        })
      ).toBeNull()
      expect(
        await stageAppImageExtractedRoot({
          appImagePath,
          appImageDescriptor: descriptor!,
          cacheRootPath
        })
      ).toBeNull()
    } finally {
      descriptor!.close()
    }
  })

  it('rejects before/after descriptor-identity drift on permission change and closes fds on error and cancellation', async () => {
    const dir = makeTempDir()
    const cacheRootPath = join(dir, 'cache')
    const appImagePath = join(dir, 'Orca.AppImage')
    createFakeAppImageScript(appImagePath, 'DRIFT_TEST')

    // 1. Before/after descriptor drift via chmod removing execute bit mid-extraction.
    const driftResult = await stageAppImageExtractedRoot({
      appImagePath,
      cacheRootPath,
      runExtract: async (path, cwd, timeoutMs, appImageFd) => {
        await runAppImageExtract(path, cwd, timeoutMs, undefined, appImageFd)
        chmodSync(path, 0o644)
      }
    })
    expect(driftResult).toBeNull()
    expect(listOpenFdsInDir(dir)).toEqual([])

    // Restore +x for spawn-failure and cancellation checks.
    chmodSync(appImagePath, 0o755)

    // 2. Spawn failure closes owned descriptor.
    const spawnFailResult = await ensureAppImageExtractedRoot({
      appImagePath,
      cacheRootPath,
      runExtract: async () => {
        throw new Error('simulated spawn failure')
      }
    })
    expect(spawnFailResult).toBeNull()
    expect(listOpenFdsInDir(dir)).toEqual([])

    // 3. Pre-aborted and mid-extraction cancellation close owned descriptors.
    const preAborted = new AbortController()
    preAborted.abort()
    expect(
      await ensureAppImageExtractedRoot({
        appImagePath,
        cacheRootPath,
        signal: preAborted.signal
      })
    ).toBeNull()
    expect(listOpenFdsInDir(dir)).toEqual([])

    const midAbort = new AbortController()
    expect(
      await stageAppImageExtractedRoot({
        appImagePath,
        cacheRootPath,
        signal: midAbort.signal,
        runExtract: async () => {
          midAbort.abort()
        }
      })
    ).toBeNull()
    expect(listOpenFdsInDir(dir)).toEqual([])

    // 4. Process-exit cleanup listener is registered while a descriptor is open and removed on close.
    const exitListenersBefore = process.listenerCount('exit')
    const retained = openAppImageDescriptor(appImagePath)
    expect(retained).not.toBeNull()
    expect(listOpenFdsInDir(dir)).toHaveLength(1)
    expect(process.listenerCount('exit')).toBe(exitListenersBefore + 1)
    retained!.close()
    expect(retained!.isClosed()).toBe(true)
    expect(process.listenerCount('exit')).toBe(exitListenersBefore)
    expect(listOpenFdsInDir(dir)).toEqual([])
  })
})
