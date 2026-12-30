import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type {
  LinuxPackageInstallRecovery,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type { LinuxPackageArtifact } from './linux-package-update-recovery'
import type * as RecoveryModule from './linux-package-update-recovery'
import type * as RecoveryActionsModule from './updater-package-recovery'

const { getPackageTypeMock, buildCommandMock, showItemInFolderMock, hashPasses } = vi.hoisted(
  () => ({
    getPackageTypeMock: vi.fn(),
    buildCommandMock: vi.fn(),
    showItemInFolderMock: vi.fn(),
    hashPasses: { count: 0 }
  })
)

vi.mock('electron', () => ({
  shell: { showItemInFolder: showItemInFolderMock }
}))

vi.mock('../updater-lifecycle-diagnostics', () => ({
  recordUpdaterLifecycle: vi.fn()
}))

vi.mock('./linux-update-package-type', () => ({ getLinuxRootPackageType: getPackageTypeMock }))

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
let recoveryActions: typeof RecoveryActionsModule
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

function createRecoveryHarness(packageType: 'deb' | 'rpm') {
  let status: UpdateStatus = {
    state: 'error',
    message: 'Install failed',
    version: VERSION,
    recovery: recoveryFor({ packageType })
  }
  const actions = new recoveryActions.LinuxPackageRecoveryActions({
    getStatus: () => status,
    sendStatus: (next) => {
      status = next
    }
  })
  return { actions, getStatus: () => status }
}

beforeEach(async () => {
  vi.resetModules()
  hashPasses.count = 0
  getPackageTypeMock.mockReset().mockReturnValue('deb')
  buildCommandMock.mockReset().mockReturnValue({ ok: true, command: 'installed command' })
  showItemInFolderMock.mockReset()
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'orca-recovery-'))
  cacheRoot = path.join(tempRoot, 'cache')
  updaterDir = path.join(cacheRoot, 'orca-updater')
  downloadDir = path.join(updaterDir, 'pending')
  outsideDir = path.join(tempRoot, 'outside')
  await fsp.mkdir(downloadDir, { recursive: true })
  await fsp.mkdir(outsideDir, { recursive: true })
  vi.stubEnv('XDG_CACHE_HOME', cacheRoot)
  recovery = await import('./linux-package-update-recovery')
  recoveryActions = await import('./updater-package-recovery')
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
  it('evicts damaged deb and rpm cache entries on recovery failure without touching outside targets or non-empty dirs', async () => {
    for (const packageType of ['deb', 'rpm'] as const) {
      getPackageTypeMock.mockReturnValue(packageType)
      const fileName = `orca.${packageType}`
      const filePath = path.join(downloadDir, fileName)

      // Damaged regular file is evicted and recovery clears so Retry Download fetches a fresh package.
      await fsp.writeFile(filePath, 'corrupt payload')
      capture({ downloadedFile: filePath })
      const damagedHarness = createRecoveryHarness(packageType)
      await expect(
        damagedHarness.actions.getLinuxPackageInstallInstructions()
      ).rejects.toBeInstanceOf(Error)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(recovery.getTrackedLinuxPackageArtifact()).toBeNull()
      expect(damagedHarness.getStatus()).toMatchObject({ state: 'error', version: VERSION })
      expect('recovery' in damagedHarness.getStatus()).toBe(false)

      // Symlink in pending is unlinked on recovery failure without touching its outside target.
      const outsideTarget = path.join(outsideDir, `target.${packageType}`)
      await fsp.writeFile(outsideTarget, PAYLOAD)
      await fsp.symlink(outsideTarget, filePath)
      capture({ downloadedFile: filePath })
      const symlinkHarness = createRecoveryHarness(packageType)
      await expect(symlinkHarness.actions.showLinuxPackage()).rejects.toBeInstanceOf(Error)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fsp.readFile(outsideTarget, 'utf8')).toBe(PAYLOAD)

      // Empty obstructing directory is removed safely via non-recursive rmdir.
      await fsp.mkdir(filePath)
      capture({ downloadedFile: filePath })
      const emptyDirHarness = createRecoveryHarness(packageType)
      await expect(
        emptyDirHarness.actions.getLinuxPackageInstallInstructions()
      ).rejects.toBeInstanceOf(Error)
      await expect(fsp.lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })

      // Non-empty obstructing directory is never recursively deleted.
      await fsp.mkdir(filePath)
      const nestedFile = path.join(filePath, 'keep.txt')
      await fsp.writeFile(nestedFile, 'keep nested')
      capture({ downloadedFile: filePath })
      const nonEmptyDirHarness = createRecoveryHarness(packageType)
      await expect(
        nonEmptyDirHarness.actions.getLinuxPackageInstallInstructions()
      ).rejects.toBeInstanceOf(Error)
      expect(await fsp.readFile(nestedFile, 'utf8')).toBe('keep nested')
      await fsp.rm(filePath, { recursive: true, force: true })
    }
  })

  it('never unlinks outside the configured updater pending directory, across siblings, or through symlinked pending', async () => {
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

  it('aborts descriptor-relative mutation when entry identity changes or ownership is lost during final verification', async () => {
    const filePath = await writePackage('orca.deb', 'corrupt')
    const badStats = await fsp.lstat(filePath)
    await fsp.unlink(filePath)
    await fsp.writeFile(filePath, PAYLOAD)

    // Replaced file with mismatched identity is never deleted.
    await expect(
      recovery.removeCachedLinuxPackageArtifact(
        { packageType: 'deb', path: filePath },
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

    // Synchronous ownership check right before descriptor-relative unlink aborts deletion.
    let owned = true
    let sawProcFdLeaf = false
    const originalLstat = fsp.lstat.bind(fsp)
    const lstatSpy = vi.spyOn(fsp, 'lstat').mockImplementation(async (...args) => {
      const target = String(args[0])
      const result = await originalLstat(...args)
      if (target.startsWith('/proc/self/fd/')) {
        sawProcFdLeaf = true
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
      expect(sawProcFdLeaf).toBe(true)
      expect(await fsp.readFile(filePath, 'utf8')).toBe(PAYLOAD)
    } finally {
      lstatSpy.mockRestore()
    }
  })
})
