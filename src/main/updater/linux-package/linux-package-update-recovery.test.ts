import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type { LinuxPackageInstallRecovery } from '../../../shared/updater/update-status-types'
import type { LinuxPackageArtifact } from './linux-package-update-recovery'
import type * as RecoveryModule from './linux-package-update-recovery'

const getPackageTypeMock = vi.hoisted(() => vi.fn())

vi.mock('./linux-update-package-type', () => ({ getLinuxRootPackageType: getPackageTypeMock }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    statSync: (file: string) => {
      if (!['/usr/bin/sudo', '/usr/bin/apt', '/usr/bin/dnf'].includes(file)) {
        throw new Error('Executable unavailable')
      }
      return actual.statSync('/bin/sh')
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
  getPackageTypeMock.mockReset().mockReturnValue('deb')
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

  it('retains the verified download when a later event is missing or invalid', () => {
    const retained = capture()
    expect(retained).not.toBeNull()
    expect(recovery.captureLinuxPackageArtifact(null)).toBeNull()
    expect(capture({ downloadedFile: 'orca.deb' })).toBeNull()
    expect(capture({ files: [{ url: 'orca.deb', sha512: 'not-a-digest' }] })).toBeNull()
    expect(recovery.getTrackedLinuxPackageArtifact()).toBe(retained)
  })
})

describePosix('resolveLinuxPackageInstallInstructions', () => {
  it.skipIf(process.platform !== 'linux' && !existsSync('/sbin/sha512sum'))(
    'installs only the verified copy even if the cached RPM changes after copying the command',
    async () => {
      getPackageTypeMock.mockReturnValue('rpm')
      const file = await writePackage("Orca's update.rpm")
      capture({ downloadedFile: file })
      const result = await recovery.resolveLinuxPackageInstallInstructions(
        recoveryFor({ packageType: 'rpm' })
      )
      if (!result.ok) {
        throw new Error(result.reason)
      }

      // Emulate a sudo rule allowing only the package manager. Never execute a real installer.
      const command = result.command
        .replaceAll('/usr/bin/sudo ', '/bin/sh ./authorize ')
        .replaceAll('/usr/bin/dnf', './dnf')
        .replace('/var/tmp/', './')
      expect(command).not.toContain('sudo')
      const mode = process.platform === 'darwin' ? 'stat -f %Lp' : 'stat -c %a'
      await fsp.writeFile(
        path.join(tempRoot, 'authorize'),
        [
          '#!/bin/sh',
          '[ "$1" = ./dnf ] || exit 2',
          'for pkg do :; done',
          `[ "$(${mode} "$pkg")" = 400 ] || exit 3`,
          `[ "$(${mode} "$(dirname "$pkg")")" = 500 ] || exit 4`,
          'echo replaced > "$CACHE"',
          'cat "$pkg" >> installed'
        ].join('\n')
      )
      const run = (input = 'y\n') =>
        spawnSync('/bin/sh', ['-c', command], {
          cwd: tempRoot,
          env: { CACHE: file },
          input
        })
      const installed = path.join(tempRoot, 'installed')

      expect(run('').status).toBe(1)
      expect(existsSync(installed)).toBe(false)

      await fsp.writeFile(file, `${PAYLOAD}x`)
      expect(run().status).toBe(1)
      expect(existsSync(installed)).toBe(false)

      await fsp.writeFile(file, PAYLOAD)
      expect(run().status).toBe(0)
      expect(await fsp.readFile(installed, 'utf8')).toBe('orca package payloadorca package payload')
    }
  )

  it('refuses installation when the pending cache stops being a directory', async () => {
    await writePackage('orca.deb')
    capture()
    await fsp.rename(downloadDir, path.join(updaterDir, 'retired'))
    await fsp.writeFile(downloadDir, 'unusable cache')

    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'read-failed'
    })
  })

  it('reports missing when the package was deleted', async () => {
    const filePath = await writePackage('orca.deb')
    capture()
    await fsp.rm(filePath)
    await expect(recovery.resolveLinuxPackageInstallInstructions(recoveryFor())).resolves.toEqual({
      ok: false,
      reason: 'missing'
    })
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
    await expect(
      recovery.resolveLinuxPackageInstallInstructions(recoveryFor())
    ).resolves.toMatchObject({
      ok: true,
      packageFileName: 'orca.deb'
    })
  })
})
