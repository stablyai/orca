import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type { LinuxPackageInstallRecovery } from '../../../shared/updater/update-status-types'
import type { LinuxPackageArtifact } from './linux-package-update-recovery'
import type * as RecoveryModule from './linux-package-update-recovery'

const { getPackageTypeMock, buildCommandMock, hashPasses } = vi.hoisted(() => ({
  getPackageTypeMock: vi.fn(),
  buildCommandMock: vi.fn(),
  hashPasses: { count: 0 }
}))

vi.mock('./linux-update-package-type', () => ({
  getLinuxRootPackageType: getPackageTypeMock,
  readLinuxPackageType: async () => getPackageTypeMock() ?? 'non-root'
}))

vi.mock('./linux-package-install-command', () => ({
  buildLinuxPackageInstallCommand: buildCommandMock
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      hashPasses.count += 1
      return actual.createReadStream(...args)
    }
  }
})

// These fixtures require POSIX modes, symlinks, and XDG cache paths.
const describePosix = describe.skipIf(process.platform === 'win32')
// Descriptor-relative cache mutation requires Linux /proc/self/fd.
const describeLinux = describe.skipIf(process.platform !== 'linux')

const VERSION = '1.2.3'
const PAYLOAD = 'orca package payload'
const SHA512 = createHash('sha512').update(PAYLOAD).digest('base64')

let recovery: typeof RecoveryModule
let tempRoot: string
let cacheRoot: string
let updaterDir: string
let downloadDir: string
let outsideDir: string

function recoveryFor(overrides: Partial<LinuxPackageInstallRecovery> = {}) {
  return {
    kind: 'linux-package-install',
    packageType: 'deb',
    reason: 'package-install-failed',
    version: VERSION,
    ...overrides
  } satisfies LinuxPackageInstallRecovery
}

async function writePackage(name: string, contents = PAYLOAD): Promise<string> {
  const filePath = path.join(downloadDir, name)
  await fsp.writeFile(filePath, contents)
  return filePath
}

function capture(overrides: Record<string, unknown> = {}): LinuxPackageArtifact | null {
  const downloadedFile =
    typeof overrides.downloadedFile === 'string'
      ? overrides.downloadedFile
      : path.join(downloadDir, 'orca.deb')
  return recovery.captureLinuxPackageArtifact({
    version: VERSION,
    files: [{ url: path.basename(downloadedFile), sha512: SHA512 }],
    ...overrides,
    downloadedFile
  })
}

beforeEach(async () => {
  vi.resetModules()
  hashPasses.count = 0
  getPackageTypeMock.mockReset().mockReturnValue('deb')
  buildCommandMock.mockReset().mockReturnValue({ ok: true, command: 'installed command' })
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'orca-recovery-'))
  cacheRoot = path.join(tempRoot, 'cache')
  updaterDir = path.join(cacheRoot, 'orca-updater')
  downloadDir = path.join(updaterDir, 'pending')
  outsideDir = path.join(tempRoot, 'outside')
  await fsp.mkdir(downloadDir, { recursive: true })
  await fsp.mkdir(outsideDir, { recursive: true })
  vi.stubEnv('XDG_CACHE_HOME', cacheRoot)
  recovery = await import('./linux-package-update-recovery')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fsp.rm(tempRoot, { recursive: true, force: true })
})

describe('captureLinuxPackageArtifact', () => {
  it('matches a percent-encoded relative URL against the decoded basename', () => {
    const downloadedFile = path.join(downloadDir, 'Orca Setup 1.2.3.deb')
    capture({ downloadedFile, files: [{ url: 'Orca%20Setup%201.2.3.deb', sha512: SHA512 }] })
    expect(recovery.getTrackedLinuxPackageArtifact()?.path).toBe(downloadedFile)
  })

  it('refuses an ambiguous basename with two different digests', () => {
    capture({
      files: [
        { url: 'orca.deb', sha512: SHA512 },
        { url: 'https://mirror.example.com/orca.deb', sha512: 'conflicting-digest' }
      ]
    })
    expect(recovery.getTrackedLinuxPackageArtifact()).toBeNull()
  })

  it('refuses a digest that cannot decode to 64 bytes', () => {
    // Invalid release metadata must not arm recovery that blames the downloaded file.
    capture({
      files: [{ url: 'orca.deb', sha512: createHash('sha256').update(PAYLOAD).digest('base64') }]
    })
    expect(recovery.getTrackedLinuxPackageArtifact()).toBeNull()
  })

  it('refuses a digest with characters outside the base64 alphabet', () => {
    // Buffer.from silently drops invalid characters unless checked by a round trip.
    capture({ files: [{ url: 'orca.deb', sha512: `${SHA512.slice(0, 4)}!${SHA512.slice(4)}` }] })
    expect(recovery.getTrackedLinuxPackageArtifact()).toBeNull()
  })
})

describePosix('digest validation', () => {
  it('rejects a package whose contents changed', async () => {
    const filePath = await writePackage('orca.deb')
    capture()
    await fsp.writeFile(filePath, 'tampered payload')
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'hash-mismatch'
    })
  })
})

describePosix('cache containment', () => {
  it('rejects a directory in place of the package', async () => {
    await fsp.mkdir(path.join(downloadDir, 'orca.deb'))
    capture()
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'not-regular'
    })
  })

  it('rejects a symlink to a real package inside the cache', async () => {
    await writePackage('real.deb')
    const linkPath = path.join(downloadDir, 'orca.deb')
    await fsp.symlink(path.join(downloadDir, 'real.deb'), linkPath)
    capture()
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'not-regular'
    })
  })
})

// Pending-directory shape is defense in depth; cache-root containment excludes other users’ swap locations.
describePosix('pending-directory anchoring', () => {
  it('rejects a pending directory buried deeper than one level under the cache root', async () => {
    const deepPending = path.join(cacheRoot, 'evil', 'nested', 'pending')
    await fsp.mkdir(deepPending, { recursive: true })
    const filePath = path.join(deepPending, 'orca.deb')
    await fsp.writeFile(filePath, PAYLOAD)
    capture({ downloadedFile: filePath })
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'not-regular'
    })
  })

  it('accepts a pending directory reached through a symlink that stays in the cache', async () => {
    await writePackage('orca.deb')
    await fsp.symlink(updaterDir, path.join(cacheRoot, 'link-to-updater'))
    capture({ downloadedFile: path.join(cacheRoot, 'link-to-updater', 'pending', 'orca.deb') })
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: true,
      command: 'installed command',
      packageFileName: 'orca.deb'
    })
  })
})

describeLinux('cached package eviction safety', () => {
  it('never unlinks outside the configured updater pending directory or deletes non-empty directories', async () => {
    const outsideDeb = path.join(outsideDir, 'outside.deb')
    await fsp.writeFile(outsideDeb, 'do not delete')
    const outsidePending = path.join(outsideDir, 'pending')
    await fsp.mkdir(outsidePending, { recursive: true })
    const escapedDeb = path.join(outsidePending, 'escaped.deb')
    await fsp.writeFile(escapedDeb, 'do not delete')
    await fsp.symlink(outsideDir, path.join(cacheRoot, 'escape-updater'))
    const siblingPending = path.join(cacheRoot, 'other', 'pending')
    await fsp.mkdir(siblingPending, { recursive: true })
    const siblingDeb = path.join(siblingPending, 'sibling.deb')
    await fsp.writeFile(siblingDeb, 'keep sibling')
    const nonPackage = path.join(downloadDir, 'notes.txt')
    await fsp.writeFile(nonPackage, 'keep')
    const nonEmptyDir = path.join(downloadDir, 'nonempty.deb')
    await fsp.mkdir(nonEmptyDir)
    const nestedFile = path.join(nonEmptyDir, 'nested.txt')
    await fsp.writeFile(nestedFile, 'do not delete nested')

    await expect(
      recovery.removeCachedLinuxPackageArtifact({
        packageType: 'deb',
        path: path.join(downloadDir, '..', '..', '..', 'outside', 'outside.deb')
      })
    ).resolves.toBe(false)
    await expect(
      recovery.removeCachedLinuxPackageArtifact({
        packageType: 'deb',
        path: path.join(cacheRoot, 'escape-updater', 'pending', 'escaped.deb')
      })
    ).resolves.toBe(false)
    await expect(
      recovery.removeCachedLinuxPackageArtifact({ packageType: 'deb', path: siblingDeb })
    ).resolves.toBe(false)
    await expect(
      recovery.removeCachedLinuxPackageArtifact({ packageType: 'deb', path: nonPackage })
    ).resolves.toBe(false)
    await expect(
      recovery.removeCachedLinuxPackageArtifact({ packageType: 'deb', path: nonEmptyDir })
    ).resolves.toBe(false)
    expect(await fsp.readFile(nonPackage, 'utf8')).toBe('keep')
    expect(await fsp.readFile(nestedFile, 'utf8')).toBe('do not delete nested')

    // Symlinked configured pending directory pointing to a sibling must never delete into the sibling.
    await fsp.rm(downloadDir, { recursive: true, force: true })
    await fsp.symlink(siblingPending, downloadDir)
    await expect(
      recovery.removeCachedLinuxPackageArtifact({
        packageType: 'deb',
        path: path.join(downloadDir, 'sibling.deb')
      })
    ).resolves.toBe(false)

    expect(await fsp.readFile(outsideDeb, 'utf8')).toBe('do not delete')
    expect(await fsp.readFile(escapedDeb, 'utf8')).toBe('do not delete')
    expect(await fsp.readFile(siblingDeb, 'utf8')).toBe('keep sibling')
  })

  it('evicts broken deb and rpm cache entries while preserving intact, untrusted-digest, unreadable, or superseded files', async () => {
    for (const packageType of ['deb', 'rpm'] as const) {
      getPackageTypeMock.mockReturnValue(packageType)
      const fileName = `orca.${packageType}`
      const filePath = path.join(downloadDir, fileName)
      const infoPath = path.join(downloadDir, 'update-info.json')

      // Valid cached package is preserved.
      await fsp.writeFile(filePath, PAYLOAD)
      capture({ downloadedFile: filePath })
      await expect(recovery.prepareLinuxPackageCacheForDownload(VERSION)).resolves.toEqual({
        kind: 'proceed-to-native'
      })
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)

      // Corrupt cached package is removed even after tracked recovery state was cleared.
      await fsp.writeFile(filePath, 'corrupt')
      recovery.clearTrackedLinuxPackageArtifact()
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })

      // Isolate metadata-only recovery by clearing the retained candidate via a version change.
      recovery.clearTrackedLinuxPackageArtifactForOtherVersion('9.9.9')
      await fsp.mkdir(filePath)
      await fsp.writeFile(infoPath, JSON.stringify({ fileName, sha512: SHA512 }))
      await recovery.prepareLinuxPackageCacheForDownload(VERSION, {
        downloadedUpdateHelper: null
      })
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })

      // Missing or malformed digest in metadata must not evict an intact regular file.
      await fsp.writeFile(filePath, PAYLOAD)
      await fsp.writeFile(infoPath, JSON.stringify({ fileName }))
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)

      await fsp.writeFile(infoPath, JSON.stringify({ fileName, sha512: 'not-valid-base64!' }))
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)

      // Non-empty obstructing directory fails safely without recursive deletion.
      await fsp.unlink(filePath)
      await fsp.mkdir(filePath)
      const keepNested = path.join(filePath, 'keep.txt')
      await fsp.writeFile(keepNested, 'keep')
      await fsp.writeFile(infoPath, JSON.stringify({ fileName, sha512: SHA512 }))
      await expect(recovery.prepareLinuxPackageCacheForDownload(VERSION)).rejects.toThrow(
        'Could not remove invalid cached update package before downloading.'
      )
      expect(await fsp.readFile(keepNested, 'utf8')).toBe('keep')
      await fsp.rm(filePath, { recursive: true, force: true })

      // Symlink in pending is unlinked without touching its outside target.
      const outsideTarget = path.join(outsideDir, `target.${packageType}`)
      await fsp.writeFile(outsideTarget, PAYLOAD)
      await fsp.symlink(outsideTarget, filePath)
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fsp.readFile(outsideTarget, 'utf8')).toBe(PAYLOAD)

      // Cancelled preparation and stale ownership/identity guards never delete a file.
      await fsp.writeFile(filePath, 'corrupt')
      const abortController = new AbortController()
      abortController.abort()
      await expect(
        recovery.prepareLinuxPackageCacheForDownload(VERSION, undefined, {
          signal: abortController.signal
        })
      ).resolves.toEqual({ kind: 'aborted' })
      expect(await fsp.readFile(filePath, 'utf8')).toBe('corrupt')

      const badStats = await fsp.lstat(filePath)
      await fsp.unlink(filePath)
      await fsp.writeFile(filePath, PAYLOAD)
      await expect(
        recovery.removeCachedLinuxPackageArtifact(
          { packageType, path: filePath },
          {
            canMutate: () => false
          }
        )
      ).resolves.toBe(false)
      await expect(
        recovery.removeCachedLinuxPackageArtifact(
          { packageType, path: filePath },
          {
            expectedEntry: {
              dev: badStats.dev,
              ino: badStats.ino,
              size: badStats.size,
              mtimeMs: badStats.mtimeMs,
              kind: 'file'
            }
          }
        )
      ).resolves.toBe(false)
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)

      // Transient read error (unreadable regular file) fails safely without deleting the file.
      if (process.getuid?.() !== 0) {
        await fsp.chmod(filePath, 0o000)
        try {
          await expect(recovery.prepareLinuxPackageCacheForDownload(VERSION)).rejects.toThrow(
            'Could not read cached update package before downloading.'
          )
          await expect(fsp.lstat(filePath)).resolves.toBeTruthy()
        } finally {
          await fsp.chmod(filePath, 0o600)
        }
      }

      await fsp.rm(filePath, { force: true })
      await fsp.rm(infoPath, { force: true })
    }
  })

  it('reuses intact packages under an in-root updater-directory alias while rejecting symlinked pending and unsafe mutations', async () => {
    const realUpdaterDir = path.join(cacheRoot, 'real-updater')
    const realPendingDir = path.join(realUpdaterDir, 'pending')
    await fsp.rm(updaterDir, { recursive: true, force: true })
    await fsp.mkdir(realPendingDir, { recursive: true })
    await fsp.symlink(realUpdaterDir, updaterDir)

    for (const byteSize of [1024, 10240]) {
      const payload = Buffer.alloc(byteSize, byteSize === 1024 ? 0x61 : 0x62)
      const digest = createHash('sha512').update(payload).digest('base64')
      const fileName = `orca-${byteSize}.deb`
      const realFilePath = path.join(realPendingDir, fileName)
      const aliasFilePath = path.join(updaterDir, 'pending', fileName)
      await fsp.writeFile(realFilePath, payload)
      await fsp.writeFile(
        path.join(realPendingDir, 'update-info.json'),
        JSON.stringify({ fileName, sha512: digest })
      )
      capture({ downloadedFile: aliasFilePath, files: [{ url: fileName, sha512: digest }] })

      await expect(
        recovery.prepareLinuxPackageCacheForDownload(VERSION, {
          updateInfoAndProvider: {
            info: { version: VERSION, files: [{ url: fileName, sha512: digest }] }
          },
          downloadedUpdateHelper: {
            cacheDir: updaterDir,
            cacheDirForPendingUpdate: path.join(updaterDir, 'pending'),
            file: aliasFilePath,
            versionInfo: { version: VERSION },
            fileInfo: { info: { sha512: digest } }
          }
        })
      ).resolves.toEqual({
        kind: 'verified-readonly-reuse',
        packageType: 'deb',
        version: VERSION,
        downloadedFile: realFilePath,
        fileName,
        sha512: digest
      })

      const actualPayload = await fsp.readFile(realFilePath)
      expect(actualPayload.byteLength).toBe(payload.byteLength)
      expect(actualPayload.equals(payload)).toBe(true)
    }

    // Corrupt entry under a symlinked updater directory rejects mutation and preserves the file.
    const corruptName = 'orca-1024.deb'
    const corruptRealPath = path.join(realPendingDir, corruptName)
    await fsp.writeFile(corruptRealPath, 'corrupt-bytes')
    const validDigest = createHash('sha512').update(Buffer.alloc(1024, 0x61)).digest('base64')
    await fsp.writeFile(
      path.join(realPendingDir, 'update-info.json'),
      JSON.stringify({ fileName: corruptName, sha512: validDigest })
    )
    capture({
      downloadedFile: path.join(updaterDir, 'pending', corruptName),
      files: [{ url: corruptName, sha512: validDigest }]
    })
    await expect(recovery.prepareLinuxPackageCacheForDownload(VERSION)).rejects.toBeInstanceOf(
      Error
    )
    expect(await fsp.readFile(corruptRealPath, 'utf8')).toBe('corrupt-bytes')

    // Symlinked pending inside the alias target is rejected even for read-only inspection.
    const siblingPending = path.join(cacheRoot, 'other', 'pending')
    await fsp.mkdir(siblingPending, { recursive: true })
    await fsp.rm(realPendingDir, { recursive: true, force: true })
    await fsp.symlink(siblingPending, realPendingDir)
    await expect(recovery.prepareLinuxPackageCacheForDownload(VERSION)).rejects.toBeInstanceOf(
      Error
    )
  })

  it('fails closed on a fresh helper when a symlinked updater alias has a corrupt package, cache miss, or invalid metadata, preserving sibling files', async () => {
    const siblingUpdaterDir = path.join(cacheRoot, 'other-updater')
    const siblingPendingDir = path.join(siblingUpdaterDir, 'pending')
    await fsp.rm(updaterDir, { recursive: true, force: true })
    await fsp.mkdir(siblingPendingDir, { recursive: true })
    await fsp.symlink(siblingUpdaterDir, updaterDir)

    const fileName = 'orca.deb'
    const siblingDebPath = path.join(siblingPendingDir, fileName)
    const siblingInfoPath = path.join(siblingPendingDir, 'update-info.json')
    const keepPath = path.join(siblingPendingDir, 'keep.txt')
    await fsp.writeFile(siblingDebPath, 'corrupt-package-bytes')
    await fsp.writeFile(siblingInfoPath, JSON.stringify({ fileName, sha512: SHA512 }))
    await fsp.writeFile(keepPath, 'keep sibling file')

    const freshUpdater = {
      downloadUpdate: vi.fn(),
      updateInfoAndProvider: {
        info: { version: VERSION, files: [{ url: fileName, sha512: SHA512 }] }
      },
      downloadedUpdateHelper: null,
      getOrCreateDownloadHelper: () => ({
        cacheDir: updaterDir,
        cacheDirForPendingUpdate: path.join(updaterDir, 'pending'),
        file: null,
        versionInfo: null,
        fileInfo: null
      })
    }

    // Corrupt package on a fresh helper must fail closed before native validation can clear the sibling dir.
    await expect(
      recovery.prepareLinuxPackageCacheForDownload(VERSION, freshUpdater)
    ).rejects.toBeInstanceOf(Error)
    expect(await fsp.readFile(keepPath, 'utf8')).toBe('keep sibling file')
    expect(await fsp.readFile(siblingDebPath, 'utf8')).toBe('corrupt-package-bytes')

    // Cache miss under a symlinked alias must fail closed rather than writing into the sibling dir.
    await fsp.unlink(siblingDebPath)
    await expect(
      recovery.prepareLinuxPackageCacheForDownload(VERSION, freshUpdater)
    ).rejects.toBeInstanceOf(Error)
    expect(await fsp.readFile(keepPath, 'utf8')).toBe('keep sibling file')

    // Non-regular entry under a symlinked alias must fail closed without modifying the sibling dir.
    await fsp.mkdir(siblingDebPath)
    await expect(
      recovery.prepareLinuxPackageCacheForDownload(VERSION, freshUpdater)
    ).rejects.toBeInstanceOf(Error)
    expect((await fsp.lstat(siblingDebPath)).isDirectory()).toBe(true)
    expect(await fsp.readFile(keepPath, 'utf8')).toBe('keep sibling file')
    await fsp.rmdir(siblingDebPath)

    // Invalid metadata under a symlinked alias must fail closed even when the package bytes match.
    await fsp.writeFile(siblingDebPath, PAYLOAD)
    await fsp.writeFile(siblingInfoPath, '{invalid-json')
    await expect(
      recovery.prepareLinuxPackageCacheForDownload(VERSION, freshUpdater)
    ).rejects.toBeInstanceOf(Error)
    expect(await fsp.readFile(keepPath, 'utf8')).toBe('keep sibling file')

    // Intact package with matching metadata and release digest returns explicit read-only reuse.
    await fsp.writeFile(siblingInfoPath, JSON.stringify({ fileName, sha512: SHA512 }))
    await expect(
      recovery.prepareLinuxPackageCacheForDownload(VERSION, freshUpdater)
    ).resolves.toEqual({
      kind: 'verified-readonly-reuse',
      packageType: 'deb',
      version: VERSION,
      downloadedFile: siblingDebPath,
      fileName,
      sha512: SHA512
    })
    expect(await fsp.readFile(keepPath, 'utf8')).toBe('keep sibling file')
    expect(await fsp.readFile(siblingDebPath, 'utf8')).toBe(PAYLOAD)
  })

  it('aborts mutation synchronously when ownership is lost during final verification', async () => {
    const filePath = await writePackage('orca.deb', 'corrupt')
    let owned = true
    const originalLstat = fsp.lstat.bind(fsp)
    const lstatSpy = vi.spyOn(fsp, 'lstat').mockImplementation(async (...args) => {
      const target = String(args[0])
      const result = await originalLstat(...args)
      if (target.startsWith('/proc/self/fd/')) {
        owned = false
      }
      return result
    })
    try {
      await expect(
        recovery.removeCachedLinuxPackageArtifact(
          { packageType: 'deb', path: filePath },
          { canMutate: () => owned }
        )
      ).resolves.toBe(false)
      expect(await fsp.readFile(filePath, 'utf8')).toBe('corrupt')
    } finally {
      lstatSpy.mockRestore()
    }
  })
})
