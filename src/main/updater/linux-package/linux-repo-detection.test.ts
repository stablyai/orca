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

const APT = 'https://downloads.orca.dev/apt'
const RPM = 'https://downloads.orca.dev/rpm/stable'
const tempDirs: string[] = []
const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-linux-repo-detect-'))
  tempDirs.push(dir)
  return dir
}
const deb822 = (fields: Record<string, string> = {}): string =>
  Object.entries({ Types: 'deb', URIs: APT, Suites: 'stable', Components: 'main', ...fields })
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')

afterEach(() => tempDirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

describe('linux-repo-detection', () => {
  it('evaluates DEB822, APT .list, and RPM .repo stanzas including arch and indentation rules', () => {
    const d = deb822
    const s = `deb [arch=amd64 signed-by=/usr/share/keyrings/orca-ide.gpg] ${APT} stable main`
    const multi = `Types: deb deb-src\nURIs: https://o.ex/apt ${APT}/\nSuites: testing stable\nComponents: contrib main`
    const deb: [string, boolean, string?][] = [
      [`# Auto\n${d({ 'Signed-By': '/usr/share/keyrings/orca-ide.gpg' })}`, true],
      [d({ Enabled: 'no' }), false],
      [`${d({ Enabled: 'false' })}\n\n${d({ URIs: `\n  ${APT}/` })}`, true],
      [d({ Types: 'deb-src' }), false],
      [d({ URIs: `https://evil-downloads.orca.dev/apt ${APT}2` }), false],
      [multi, true],
      [d({ Suites: 'testing' }), false],
      [d({ URIs: `${APT}/testing` }), false],
      [d({ Components: 'contrib' }), false],
      [d({ Architectures: 'amd64' }), true, 'x64'],
      [d({ Architectures: 'amd64' }), false, 'arm64'],
      [d({ Architectures: 'amd64 arm64' }), true, 'arm64'],
      [d({ 'Architectures-Remove': 'amd64' }), false, 'x64'],
      [d({ 'Architectures-Remove': 'arm64' }), true, 'x64'],
      [d({ 'Architectures-Remove': 'arm64' }), false, 'arm64'],
      [d({ 'Architectures-Remove': 'amd64', 'Architectures-Add': 'amd64' }), false, 'x64'],
      [d({ 'Architectures-Add': 'amd64', 'Architectures-Remove': 'amd64' }), false, 'x64'],
      [
        d({
          Architectures: 'arm64',
          'Architectures-Remove': 'amd64',
          'Architectures-Add': 'amd64'
        }),
        false,
        'x64'
      ],
      [
        d({
          Architectures: 'arm64',
          'Architectures-Add': 'amd64',
          'Architectures-Remove': 'amd64'
        }),
        false,
        'x64'
      ],
      [d({ Architectures: 'arm64', 'Architectures-Add': 'amd64' }), true, 'x64'],
      [d({ Architectures: 'amd64 arm64', 'Architectures-Remove': 'amd64' }), false, 'x64'],
      [d({ 'Architectures-Add': 'arm64' }), true, 'x64']
    ]
    deb.forEach(([raw, exp, arch = 'x64']) => expect(hasActiveDeb822OrcaRepo(raw, arch)).toBe(exp))

    const list: [string, boolean, string?][] = [
      [s, true, 'x64'],
      [s, false, 'arm64'],
      [`deb [arch=amd64,arm64] ${APT} stable main`, true, 'arm64'],
      [`deb [arch-=amd64] ${APT} stable main`, false, 'x64'],
      [`deb [arch-=amd64] ${APT} stable main`, true, 'arm64'],
      [`deb [arch+=arm64] ${APT} stable main`, true, 'x64'],
      [`deb [arch=amd64 arch-=amd64 arch+=amd64] ${APT} stable main`, false, 'x64'],
      [`deb [arch-=amd64 arch+=amd64] ${APT} stable main`, false, 'x64'],
      [`deb [arch=arm64 arch+=amd64] ${APT} stable main`, true, 'x64'],
      [`deb [arch=amd64 arch=arm64] ${APT} stable main`, false, 'x64'],
      [`deb [arch-=amd64 arch-=arm64] ${APT} stable main`, true, 'x64'],
      [`deb [arch=] ${APT} stable main`, false, 'x64'],
      [`deb [arch=arm64 arch=] ${APT} stable main`, false, 'x64'],
      [`deb [arch+=] ${APT} stable main`, false, 'x64'],
      [`deb [arch-=] ${APT} stable main`, false, 'x64'],
      [`deb [arch=,] ${APT} stable main`, false, 'x64'],
      [`deb ${APT}/ stable contrib main`, true, 'arm64'],
      ['deb HTTPS://DOWNLOADS.ORCA.DEV/apt stable main', true],
      ['deb https://downloads.orca.dev/APT stable main', false],
      [`deb ${APT} testing main`, false],
      [`deb ${APT} stable contrib`, false],
      [`# deb ${APT} stable main`, false],
      [`deb https://other.example/apt stable main # ${APT}`, false],
      [`deb-src ${APT} stable main`, false]
    ]
    list.forEach(([r, exp, a = 'x64']) => expect(hasActiveAptListOrcaRepo(`${r}\n`, a)).toBe(exp))

    const rpm = (body: string) => `[orca-ide]\n${body}\n`
    const offFirst = `${rpm(`baseurl=${RPM}\nenabled=0`)}\n[other]\nbaseurl=https://e.ex/rpm\nenabled=1\n`
    const rpmCases: [string, boolean][] = [
      [rpm(`name=Orca\nbaseurl=${RPM}\nenabled=1\ngpgcheck=1`), true],
      [rpm(`baseurl=${RPM}/`), true],
      [rpm('baseurl=HTTPS://DOWNLOADS.ORCA.DEV/rpm/stable'), true],
      [rpm('baseurl=https://downloads.orca.dev/rpm/STABLE'), false],
      [rpm('baseurl=https://downloads.orca.dev/rpm/testing\nenabled=1'), false],
      [rpm(`baseurl=${RPM}`), true],
      [offFirst, false],
      [rpm(`# baseurl=${RPM}\n; baseurl=${RPM}\nenabled=1`), false],
      [rpm(`  baseurl=${RPM}\n  enabled=0`), false],
      [rpm(`baseurl=https://m.ex/rpm\n  ${RPM}\n  enabled=1`), true],
      [rpm(`baseurl=https://m.ex/rpm\n  ${RPM}\n  enabled=0`), false],
      [`[orca]\nbaseurl=${RPM}\nenabled=1\n\n[orca]\nenabled=0\n`, false],
      [`[orca]\nbaseurl=${RPM}\nenabled=0\n\n[orca]\nenabled=1\n`, true],
      [
        `[orca]\nbaseurl=${RPM}\nenabled=1\n\n[other]\nbaseurl=https://e.ex/rpm\nenabled=1\n\n[orca]\nenabled=0\n`,
        false
      ],
      [`[orca]\nbaseurl=${RPM}\nenabled=1\n\n[orca]\nbaseurl=https://e.ex/rpm\n`, false],
      [rpm(`baseurl=${RPM}\nbaseurl=`), false],
      [rpm(`baseurl=${RPM}\nbaseurl=https://e.ex/rpm`), false],
      [rpm(`baseurl=https://e.ex/rpm\nbaseurl=\n  ${RPM}`), true]
    ]
    rpmCases.forEach(([raw, exp]) => expect(hasActiveRpmOrcaRepo(raw)).toBe(exp))
  })

  it('scans APT/RPM files live, ignores invalid/dot-prefixed APT names, .distUpgrade and >64 KiB files, and reflects edits', async () => {
    const root = makeTempDir()
    const [aptD, aptL] = [join(root, 'sources.list.d'), join(root, 'sources.list')]
    const [yumD, zyppD] = [join(root, 'yum.repos.d'), join(root, 'zypp.repos.d')]
    const debOk = () => isLinuxRepoConfigured('deb', { aptSourcesDir: aptD, aptSourcesList: aptL })
    const rpmOk = () => isLinuxRepoConfigured('rpm', { yumReposDir: yumD, zyppReposDir: zyppD })
    const [valid, pad] = [`${deb822()}\n`, '# padding\n'.repeat(7000)]

    expect(await rpmOk()).toBe(false)
    ;[aptD, yumD, zyppD].forEach((d) => mkdirSync(d, { recursive: true }))
    const steps: [() => Promise<boolean>, string, string, boolean][] = [
      [debOk, join(aptD, 'orca-ide.sources.distUpgrade'), valid, false],
      [debOk, join(aptD, '.orca.list'), `deb ${APT} stable main\n`, false],
      [debOk, join(aptD, 'orca backup.list'), `deb ${APT} stable main\n`, false],
      [debOk, join(aptD, 'custom.list'), `# deb ${APT} stable main\n`, false],
      [debOk, join(aptD, 'orca-ide.sources'), valid, true],
      [
        debOk,
        join(aptD, 'orca-ide.sources'),
        `${deb822({ 'Architectures-Remove': 'amd64 arm64' })}\n`,
        false
      ],
      [debOk, join(aptD, 'orca-ide.sources'), `${valid}Enabled: no\n`, false],
      [debOk, join(aptD, 'orca-ide.sources'), `${valid}${pad}Enabled: no\n`, false],
      [debOk, aptL, `deb ${APT} stable main\n`, true],
      [rpmOk, join(yumD, 'orca-ide.repo'), `[orca-ide]\nbaseurl=${RPM}\n${pad}enabled=0\n`, false],
      [rpmOk, join(zyppD, 'orca-ide.repo'), `[orca-ide]\nbaseurl=${RPM}\nenabled=1\n`, true],
      [rpmOk, join(zyppD, 'orca-ide.repo'), `[orca-ide]\nbaseurl=${RPM}\nenabled=0\n`, false]
    ]
    for (const [check, file, content, exp] of steps) {
      writeFileSync(file, content)
      expect(await check()).toBe(exp)
    }
  })

  it.skipIf(process.platform === 'win32')(
    'returns false immediately without hanging when orca-ide.sources is a writerless FIFO',
    async () => {
      const aptSourcesDir = join(makeTempDir(), 'sources.list.d')
      mkdirSync(aptSourcesDir, { recursive: true })
      execFileSync('mkfifo', [join(aptSourcesDir, 'orca-ide.sources')])
      const paths = { aptSourcesDir, aptSourcesList: join(aptSourcesDir, 'missing.list') }
      expect(await isLinuxRepoConfigured('deb', paths)).toBe(false)
    },
    5000
  )

  it('delegates routine stable deb/rpm with repo, allows RC/pinned, keeps repackaged managed', async () => {
    const [origPlatform, origRes] = [process.platform, process.resourcesPath]
    let [dpkg, repo] = [true, true]
    const appEnv = {
      hasAppEnvironment: () => true,
      getAppEnvironment: () => ({ isPackaged: () => true })
    }
    vi.doMock('#shared/app-lifecycle/app-environment', () => appEnv)
    vi.doMock('./linux-package-install-command', () => ({
      hasTrustedPackageManagerFor: async () => true
    }))
    vi.doMock('./linux-repo-detection', () => ({ isLinuxRepoConfigured: async () => repo }))
    vi.doMock('node:fs/promises', async (orig) => {
      const actual = await orig<typeof FsPromises>()
      return {
        ...actual,
        access: async (p: Parameters<typeof actual.access>[0]) => {
          if (p !== '/var/lib/dpkg/info/orca-ide.list') {
            return actual.access(p)
          }
          if (!dpkg) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }
      }
    })
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      for (const [m, d, r, version, isRoutineRelease, exp] of [
        ['deb', true, true, '1.4.325', true, true],
        ['deb', true, true, '1.4.325-rc.1', true, false],
        ['deb', true, true, '1.4.325', false, false],
        ['rpm', false, false, '1.4.325', true, false],
        ['deb', false, false, '1.4.325-rc.1', false, true]
      ] as const) {
        vi.resetModules()
        ;[dpkg, repo] = [d, r]
        const dir = makeTempDir()
        writeFileSync(join(dir, 'package-type'), m, 'utf8')
        Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true })
        const mod = await import('./linux-update-package-type')
        expect(await mod.isExternallyManagedLinuxInstall({ version, isRoutineRelease })).toBe(exp)
      }
      const base = { state: 'available' as const, version: '1.4.325', changelog: null }
      const managed = { ...base, externallyManaged: true }
      expect([statusesEqual(managed, base), statusesEqual(managed, { ...managed })]).toEqual([
        false,
        true
      ])
    } finally {
      vi.resetModules()
      const ids = [
        'node:fs/promises',
        '#shared/app-lifecycle/app-environment',
        './linux-package-install-command',
        './linux-repo-detection'
      ]
      ids.forEach((id) => vi.doUnmock(id))
      Object.defineProperty(process, 'platform', { value: origPlatform })
      Object.defineProperty(process, 'resourcesPath', { value: origRes, configurable: true })
    }
  })
})
