import {
  lstatSync,
  mkdtempSync,
  readdirSync,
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
})
