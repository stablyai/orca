import { execFileSync } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hasActiveAptListOrcaRepo,
  hasActiveDeb822OrcaRepo,
  hasActiveRpmOrcaRepo,
  isLinuxRepoConfigured
} from './linux-repo-detection'
import { statusesEqual } from '../releases/updater-fallback'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-linux-repo-detect-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('linux-repo-detection parsers', () => {
  it('detects active DEB822 stanzas and ignores Enabled: no, comments, deb-src, and unrelated hosts', () => {
    expect(
      hasActiveDeb822OrcaRepo(`
# Automatically configured
Types: deb
URIs: https://downloads.orca.dev/apt
Suites: stable
Components: main
Signed-By: /usr/share/keyrings/orca-ide.gpg
`)
    ).toBe(true)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://downloads.orca.dev/apt
Suites: stable
Components: main
Enabled: no
`)
    ).toBe(false)

    // Continuation lines and second active stanza after a disabled stanza.
    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://downloads.orca.dev/apt
Enabled: false

Types: deb
URIs:
  https://downloads.orca.dev/apt/
Suites: stable
Components: main
`)
    ).toBe(true)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb-src
URIs: https://downloads.orca.dev/apt
Suites: stable
Components: main
`)
    ).toBe(false)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://evil-downloads.orca.dev/apt https://downloads.orca.dev/apt2
Suites: stable
Components: main
`)
    ).toBe(false)

    // Exact endpoint, suite, and component matching (including multi-value fields).
    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb deb-src
URIs: https://other.example/apt https://downloads.orca.dev/apt/
Suites: testing stable
Components: contrib main
`)
    ).toBe(true)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://downloads.orca.dev/apt
Suites: testing
Components: main
`)
    ).toBe(false)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://downloads.orca.dev/apt/testing
Suites: stable
Components: main
`)
    ).toBe(false)

    expect(
      hasActiveDeb822OrcaRepo(`
Types: deb
URIs: https://downloads.orca.dev/apt
Suites: stable
Components: contrib
`)
    ).toBe(false)
  })

  it('detects active one-line APT entries and ignores comments, deb-src, and unrelated or non-stable URLs', () => {
    expect(
      hasActiveAptListOrcaRepo(
        'deb [arch=amd64 signed-by=/usr/share/keyrings/orca-ide.gpg] https://downloads.orca.dev/apt stable main\n'
      )
    ).toBe(true)
    expect(
      hasActiveAptListOrcaRepo('deb https://downloads.orca.dev/apt/ stable contrib main\n')
    ).toBe(true)
    expect(hasActiveAptListOrcaRepo('deb HTTPS://DOWNLOADS.ORCA.DEV/apt stable main\n')).toBe(true)
    expect(hasActiveAptListOrcaRepo('deb https://downloads.orca.dev/APT stable main\n')).toBe(false)
    expect(hasActiveAptListOrcaRepo('deb https://downloads.orca.dev/apt testing main\n')).toBe(
      false
    )
    expect(hasActiveAptListOrcaRepo('deb https://downloads.orca.dev/apt stable contrib\n')).toBe(
      false
    )
    expect(hasActiveAptListOrcaRepo('# deb https://downloads.orca.dev/apt stable main\n')).toBe(
      false
    )
    expect(
      hasActiveAptListOrcaRepo(
        'deb https://other.example/apt stable main # https://downloads.orca.dev/apt\n'
      )
    ).toBe(false)
    expect(hasActiveAptListOrcaRepo('deb-src https://downloads.orca.dev/apt stable main\n')).toBe(
      false
    )
  })

  it('detects active RPM .repo sections and requires the exact /rpm/stable endpoint', () => {
    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
name=Orca
baseurl=https://downloads.orca.dev/rpm/stable
enabled=1
gpgcheck=1
`)
    ).toBe(true)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=https://downloads.orca.dev/rpm/stable/
`)
    ).toBe(true)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=HTTPS://DOWNLOADS.ORCA.DEV/rpm/stable
`)
    ).toBe(true)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=https://downloads.orca.dev/rpm/STABLE
`)
    ).toBe(false)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=https://downloads.orca.dev/rpm/testing
enabled=1
`)
    ).toBe(false)

    // Omitted enabled defaults to enabled in dnf/yum/zypper.
    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=https://downloads.orca.dev/rpm/stable
`)
    ).toBe(true)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
baseurl=https://downloads.orca.dev/rpm/stable
enabled=0

[other]
baseurl=https://example.com/rpm
enabled=1
`)
    ).toBe(false)

    expect(
      hasActiveRpmOrcaRepo(`
[orca-ide]
# baseurl=https://downloads.orca.dev/rpm/stable
; baseurl=https://downloads.orca.dev/rpm/stable
enabled=1
`)
    ).toBe(false)
  })
})

describe('isLinuxRepoConfigured filesystem scan', () => {
  it('reads APT .sources/.list/sources.list live, ignores .distUpgrade, and reflects edits immediately', async () => {
    const root = makeTempDir()
    const aptSourcesDir = join(root, 'sources.list.d')
    const aptSourcesList = join(root, 'sources.list')
    mkdirSync(aptSourcesDir, { recursive: true })

    // Ubuntu do-release-upgrade backup files must not count as active repos.
    writeFileSync(
      join(aptSourcesDir, 'orca-ide.sources.distUpgrade'),
      'Types: deb\nURIs: https://downloads.orca.dev/apt\nSuites: stable\nComponents: main\n'
    )
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      false
    )

    // Commented custom source stays inactive in runtime detection.
    writeFileSync(
      join(aptSourcesDir, 'custom.list'),
      '# deb https://downloads.orca.dev/apt stable main\n'
    )
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      false
    )

    const primary = join(aptSourcesDir, 'orca-ide.sources')
    writeFileSync(
      primary,
      'Types: deb\nURIs: https://downloads.orca.dev/apt\nSuites: stable\nComponents: main\n'
    )
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      true
    )

    // Live edit disabling the file takes effect immediately without restart.
    writeFileSync(
      primary,
      'Types: deb\nURIs: https://downloads.orca.dev/apt\nSuites: stable\nComponents: main\nEnabled: no\n'
    )
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      false
    )

    // Fallback to /etc/apt/sources.list works too.
    writeFileSync(aptSourcesList, 'deb https://downloads.orca.dev/apt stable main\n')
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      true
    )
  })

  it.skipIf(process.platform === 'win32')(
    'returns false immediately without hanging when orca-ide.sources is a writerless FIFO',
    async () => {
      const root = makeTempDir()
      const aptSourcesDir = join(root, 'sources.list.d')
      const aptSourcesList = join(root, 'sources.list')
      mkdirSync(aptSourcesDir, { recursive: true })
      execFileSync('mkfifo', [join(aptSourcesDir, 'orca-ide.sources')])

      await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
        false
      )
    },
    5000
  )

  it('skips oversized (>64 KiB) files instead of treating a truncated prefix as enabled', async () => {
    const root = makeTempDir()
    const aptSourcesDir = join(root, 'sources.list.d')
    const aptSourcesList = join(root, 'sources.list')
    const yumReposDir = join(root, 'yum.repos.d')
    const zyppReposDir = join(root, 'zypp.repos.d')
    mkdirSync(aptSourcesDir, { recursive: true })
    mkdirSync(yumReposDir, { recursive: true })

    const padding = `${'# padding\n'.repeat(7000)}`
    writeFileSync(
      join(aptSourcesDir, 'orca-ide.sources'),
      `Types: deb\nURIs: https://downloads.orca.dev/apt\nSuites: stable\nComponents: main\n${padding}Enabled: no\n`
    )
    await expect(isLinuxRepoConfigured('deb', { aptSourcesDir, aptSourcesList })).resolves.toBe(
      false
    )

    writeFileSync(
      join(yumReposDir, 'orca-ide.repo'),
      `[orca-ide]\nbaseurl=https://downloads.orca.dev/rpm/stable\n${padding}enabled=0\n`
    )
    await expect(isLinuxRepoConfigured('rpm', { yumReposDir, zyppReposDir })).resolves.toBe(false)
  })

  it('reads yum and zypper .repo directories and handles missing directories cleanly', async () => {
    const root = makeTempDir()
    const yumReposDir = join(root, 'yum.repos.d')
    const zyppReposDir = join(root, 'zypp.repos.d')

    await expect(isLinuxRepoConfigured('rpm', { yumReposDir, zyppReposDir })).resolves.toBe(false)

    mkdirSync(zyppReposDir, { recursive: true })
    writeFileSync(
      join(zyppReposDir, 'orca-ide.repo'),
      '[orca-ide]\nbaseurl=https://downloads.orca.dev/rpm/stable\nenabled=1\n'
    )
    await expect(isLinuxRepoConfigured('rpm', { yumReposDir, zyppReposDir })).resolves.toBe(true)

    writeFileSync(
      join(zyppReposDir, 'orca-ide.repo'),
      '[orca-ide]\nbaseurl=https://downloads.orca.dev/rpm/stable\nenabled=0\n'
    )
    await expect(isLinuxRepoConfigured('rpm', { yumReposDir, zyppReposDir })).resolves.toBe(false)
  })
})

describe('isExternallyManagedLinuxInstall and statusesEqual', () => {
  const originalPlatform = process.platform
  const originalResourcesPath = process.resourcesPath

  afterEach(() => {
    vi.resetModules()
    vi.doUnmock('node:fs/promises')
    vi.doUnmock('#shared/app-lifecycle/app-environment')
    vi.doUnmock('./linux-package-install-command')
    vi.doUnmock('./linux-repo-detection')
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    Object.defineProperty(process, 'resourcesPath', {
      value: originalResourcesPath,
      configurable: true
    })
  })

  async function loadPackageTypeModule({
    marker,
    hasManager,
    hasDpkgList,
    repoConfigured
  }: {
    marker: string
    hasManager: boolean
    hasDpkgList: boolean
    repoConfigured: boolean
  }) {
    vi.resetModules()
    const dir = makeTempDir()
    writeFileSync(join(dir, 'package-type'), marker, 'utf8')
    Object.defineProperty(process, 'platform', { value: 'linux' })
    Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true })

    vi.doMock('#shared/app-lifecycle/app-environment', () => ({
      hasAppEnvironment: () => true,
      getAppEnvironment: () => ({ isPackaged: () => true })
    }))
    vi.doMock('./linux-package-install-command', () => ({
      hasTrustedPackageManagerFor: async () => hasManager
    }))
    vi.doMock('./linux-repo-detection', () => ({
      isLinuxRepoConfigured: async () => repoConfigured
    }))
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof FsPromises>()
      return {
        ...actual,
        access: async (target: Parameters<typeof actual.access>[0]) => {
          if (target === '/var/lib/dpkg/info/orca-ide.list') {
            if (!hasDpkgList) {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            }
            return
          }
          return actual.access(target)
        }
      }
    })
    return import('./linux-update-package-type')
  }

  it('delegates routine stable .deb/.rpm offers when repo is configured, while allowing RC/pinned manual downloads', async () => {
    const mod = await loadPackageTypeModule({
      marker: 'deb',
      hasManager: true,
      hasDpkgList: true,
      repoConfigured: true
    })
    await expect(
      mod.isExternallyManagedLinuxInstall({ version: '1.4.325', isRoutineRelease: true })
    ).resolves.toBe(true)
    await expect(
      mod.isExternallyManagedLinuxInstall({ version: '1.4.325-rc.1', isRoutineRelease: true })
    ).resolves.toBe(false)
    await expect(
      mod.isExternallyManagedLinuxInstall({ version: '1.4.325', isRoutineRelease: false })
    ).resolves.toBe(false)

    const unconfigured = await loadPackageTypeModule({
      marker: 'rpm',
      hasManager: true,
      hasDpkgList: false,
      repoConfigured: false
    })
    await expect(
      unconfigured.isExternallyManagedLinuxInstall({ version: '1.4.325', isRoutineRelease: true })
    ).resolves.toBe(false)

    // Repackaged installs stay externally managed even for RC or pinned builds.
    const repackaged = await loadPackageTypeModule({
      marker: 'deb',
      hasManager: true,
      hasDpkgList: false,
      repoConfigured: false
    })
    await expect(
      repackaged.isExternallyManagedLinuxInstall({
        version: '1.4.325-rc.1',
        isRoutineRelease: false
      })
    ).resolves.toBe(true)
  })

  it('does not dedupe available statuses when externallyManaged changes for the same version', () => {
    expect(
      statusesEqual(
        { state: 'available', version: '1.4.325', changelog: null, externallyManaged: true },
        { state: 'available', version: '1.4.325', changelog: null }
      )
    ).toBe(false)
    expect(
      statusesEqual(
        { state: 'available', version: '1.4.325', changelog: null, externallyManaged: true },
        { state: 'available', version: '1.4.325', changelog: null, externallyManaged: true }
      )
    ).toBe(true)
  })
})
