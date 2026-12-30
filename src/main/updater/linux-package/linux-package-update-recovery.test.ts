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

describePosix('cached package eviction safety', () => {
  it('never unlinks outside the updater pending directory via traversal, symlinked parent, or wrong extension', async () => {
    const outsideDeb = path.join(outsideDir, 'outside.deb')
    await fsp.writeFile(outsideDeb, 'do not delete')
    const outsidePending = path.join(outsideDir, 'pending')
    await fsp.mkdir(outsidePending, { recursive: true })
    const escapedDeb = path.join(outsidePending, 'escaped.deb')
    await fsp.writeFile(escapedDeb, 'do not delete')
    await fsp.symlink(outsideDir, path.join(cacheRoot, 'escape-updater'))
    const nonPackage = path.join(downloadDir, 'notes.txt')
    await fsp.writeFile(nonPackage, 'keep')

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
      recovery.removeCachedLinuxPackageArtifact({ packageType: 'deb', path: nonPackage })
    ).resolves.toBe(false)

    expect(await fsp.readFile(outsideDeb, 'utf8')).toBe('do not delete')
    expect(await fsp.readFile(escapedDeb, 'utf8')).toBe('do not delete')
    expect(await fsp.readFile(nonPackage, 'utf8')).toBe('keep')
  })

  it('evicts broken deb and rpm cache entries (corrupt, directory, symlink) while preserving valid packages', async () => {
    for (const packageType of ['deb', 'rpm'] as const) {
      getPackageTypeMock.mockReturnValue(packageType)
      const fileName = `orca.${packageType}`
      const filePath = path.join(downloadDir, fileName)

      // Valid cached package is preserved.
      await fsp.writeFile(filePath, PAYLOAD)
      capture({ downloadedFile: filePath })
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)

      // Corrupt cached package is removed even after tracked recovery state was cleared.
      await fsp.writeFile(filePath, 'corrupt')
      recovery.clearTrackedLinuxPackageArtifact()
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })

      // Bogus directory recorded in pending update-info.json is removed.
      await fsp.mkdir(filePath)
      await fsp.writeFile(
        path.join(downloadDir, 'update-info.json'),
        JSON.stringify({ fileName, sha512: SHA512 })
      )
      await recovery.prepareLinuxPackageCacheForDownload(VERSION, {
        downloadedUpdateHelper: { cacheDirForPendingUpdate: downloadDir }
      })
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })

      // Symlink in pending is unlinked without touching its outside target.
      const outsideTarget = path.join(outsideDir, `target.${packageType}`)
      await fsp.writeFile(outsideTarget, PAYLOAD)
      await fsp.symlink(outsideTarget, filePath)
      await recovery.prepareLinuxPackageCacheForDownload(VERSION)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fsp.readFile(outsideTarget, 'utf8')).toBe(PAYLOAD)
    }
  })
})
