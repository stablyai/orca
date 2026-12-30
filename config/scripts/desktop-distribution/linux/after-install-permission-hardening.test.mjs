import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const packagingDir = join(import.meta.dirname, '../../../../resources/linux/packaging')
const scriptPath = join(packagingDir, 'after-install.sh')
const removeScriptPath = join(packagingDir, 'after-remove.sh')
const scriptSource = readFileSync(scriptPath, 'utf8')
const removeScriptSource = readFileSync(removeScriptPath, 'utf8')
const roots = []

// The postinst hardcodes /opt and /usr/bin; relocating them into a temp root lets the
// real script run unprivileged while keeping every guard and chmod under test.
function runRelocated(setup) {
  const root = mkdtempSync(join(tmpdir(), 'orca-after-install-'))
  roots.push(root)
  mkdirSync(join(root, 'opt'), { recursive: true })
  mkdirSync(join(root, 'usr/bin'), { recursive: true })
  setup(root)
  const relocated = scriptSource
    .replaceAll('/opt', `${root}/opt`)
    .replaceAll('/usr/bin', `${root}/usr/bin`)
  const relocatedPath = join(root, 'after-install.sh')
  writeFileSync(relocatedPath, relocated)
  execFileSync('bash', [relocatedPath])
  return root
}

const mode = (path) => lstatSync(path).mode & 0o7777

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('after-install.sh permission hardening', () => {
  it('never chmods through a symlinked install root', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'victim'))
      // chmod via execFileSync after mkdir: umask would otherwise clear the write bits under test.
      execFileSync('chmod', ['777', join(r, 'victim')])
      symlinkSync(join(r, 'victim'), join(r, 'opt/Orca'))
    })
    expect(mode(join(root, 'victim'))).toBe(0o777)
  })

  it('never sets setuid through a planted chrome-sandbox symlink', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'opt/orca-ide'))
      writeFileSync(join(r, 'victim-bin'), '#!/bin/sh\n')
      symlinkSync(join(r, 'victim-bin'), join(r, 'opt/orca-ide/chrome-sandbox'))
    })
    expect(mode(join(root, 'victim-bin')) & 0o4000).toBe(0)
  })

  it('still strips group/world write bits and registers the CLI shim on a real tree', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'opt/orca/resources/bin'), { recursive: true })
      writeFileSync(join(r, 'opt/orca/resources/bin/orca-ide'), '#!/bin/sh\n')
      execFileSync('chmod', ['755', join(r, 'opt/orca/resources/bin/orca-ide')])
      writeFileSync(join(r, 'opt/orca/resources/loose-file'), 'x')
      execFileSync('chmod', ['777', join(r, 'opt/orca/resources')])
      execFileSync('chmod', ['666', join(r, 'opt/orca/resources/loose-file')])
    })
    expect(mode(join(root, 'opt/orca/resources')) & 0o022).toBe(0)
    expect(mode(join(root, 'opt/orca/resources/loose-file')) & 0o022).toBe(0)
    // Case-insensitive: on macOS dev machines the /opt/Orca candidate matches this opt/orca tree first.
    expect(readlinkSync(join(root, 'usr/bin/orca-ide')).toLowerCase()).toBe(
      join(root, 'opt/orca/resources/bin/orca-ide').toLowerCase()
    )
  })

  it('chmods each find match per-path so a hardened parent precedes every child lstat', () => {
    // "{} +" batches paths and runs chmod after the whole walk, reopening the window where a
    // local user swaps an lstat-ed path for a symlink before root chmods it. The race itself
    // cannot be exercised deterministically, so pin the shape of the walk instead.
    expect(scriptSource).not.toContain('{} +')
    expect(scriptSource).toContain('-exec chmod go-w {} \\;')
  })
})

function relocateScript(source, root) {
  return source
    .replaceAll('/opt', `${root}/opt`)
    .replaceAll('/usr/bin/orca-ide', `${root}/usr/bin/orca-ide`)
    .replaceAll('/usr/share/keyrings', `${root}/usr/share/keyrings`)
    .replaceAll('/etc/apt', `${root}/etc/apt`)
    .replaceAll('/etc/pki', `${root}/etc/pki`)
    .replaceAll('/etc/yum.repos.d', `${root}/etc/yum.repos.d`)
    .replaceAll('/etc/zypp/repos.d', `${root}/etc/zypp/repos.d`)
}

function createRepoTestRoot(packageType, { withZypper = false, version = '1.4.330' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-repo-packaging-'))
  roots.push(root)
  mkdirSync(join(root, 'opt/Orca/resources/bin'), { recursive: true })
  mkdirSync(join(root, 'opt/Orca/resources/linux/packaging'), { recursive: true })
  mkdirSync(join(root, 'opt/Orca/resources/app.asar.unpacked/out'), { recursive: true })
  mkdirSync(join(root, 'usr/bin'), { recursive: true })
  mkdirSync(join(root, 'usr/share'), { recursive: true })
  mkdirSync(join(root, 'etc'), { recursive: true })
  const mockBin = join(root, 'mock-bin')
  mkdirSync(mockBin, { recursive: true })

  writeFileSync(join(root, 'opt/Orca/resources/bin/orca-ide'), '#!/bin/sh\n')
  chmodSync(join(root, 'opt/Orca/resources/bin/orca-ide'), 0o755)
  writeFileSync(join(root, 'opt/Orca/resources/package-type'), `${packageType}\n`)
  writeFileSync(
    join(root, 'opt/Orca/resources/app.asar.unpacked/out/package.json'),
    `${JSON.stringify({ name: 'orca', version }, null, 2)}\n`
  )
  writeFileSync(
    join(root, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.gpg'),
    'GPG-KEY-V1'
  )
  writeFileSync(
    join(root, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.asc'),
    '-----BEGIN PGP PUBLIC KEY BLOCK-----\nV1\n-----END PGP PUBLIC KEY BLOCK-----\n'
  )

  const aptConfigPath = join(mockBin, 'apt-config')
  writeFileSync(
    aptConfigPath,
    `#!/bin/sh
echo "apt_source_parts='${root}/etc/apt/sources.list.d/'"
echo "apt_sources_list='${root}/etc/apt/sources.list'"
`
  )
  chmodSync(aptConfigPath, 0o755)

  const dpkgPath = join(mockBin, 'dpkg')
  writeFileSync(dpkgPath, '#!/bin/sh\necho amd64\n')
  chmodSync(dpkgPath, 0o755)

  if (withZypper) {
    const zypperPath = join(mockBin, 'zypper')
    writeFileSync(zypperPath, '#!/bin/sh\nexit 0\n')
    chmodSync(zypperPath, 0o755)
  }

  return root
}

function execRelocated(source, name, root, args = [], env = {}) {
  const path = join(root, name)
  writeFileSync(path, relocateScript(source, root))
  execFileSync('bash', [path, ...args], {
    env: {
      ...process.env,
      PATH: `${join(root, 'mock-bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      ...env
    }
  })
}

describe.skipIf(process.platform === 'win32')(
  'after-install.sh and after-remove.sh repo lifecycle',
  () => {
    it('registers DEB822 APT repo, refreshes keyring on upgrade while preserving edits, and cleans up on purge only', () => {
      const root = createRepoTestRoot('deb')
      mkdirSync(join(root, 'etc/apt/sources.list.d'), { recursive: true })

      execRelocated(scriptSource, 'after-install.sh', root, ['configure'])

      const keyring = join(root, 'usr/share/keyrings/orca-ide.gpg')
      const sources = join(root, 'etc/apt/sources.list.d/orca-ide.sources')
      expect(readFileSync(keyring, 'utf8')).toBe('GPG-KEY-V1')
      expect(mode(keyring)).toBe(0o644)
      expect(mode(sources)).toBe(0o644)
      const content = readFileSync(sources, 'utf8')
      expect(content).toContain('# Managed by Orca\n')
      expect(content).toContain('Types: deb\n')
      expect(content).toContain('URIs: https://downloads.orca.dev/apt\n')
      expect(content).toContain('Suites: stable\n')
      expect(content).toContain('Components: main\n')
      expect(content).toContain('Architectures: amd64\n')
      expect(content).toContain(`Signed-By: ${keyring}\n`)

      // User disables repo; upgrade must refresh keyring without overwriting user edit.
      writeFileSync(sources, `${content}Enabled: no\n`)
      writeFileSync(
        join(root, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.gpg'),
        'GPG-KEY-V2'
      )
      execRelocated(scriptSource, 'after-install.sh', root, ['configure'])
      expect(readFileSync(keyring, 'utf8')).toBe('GPG-KEY-V2')
      expect(readFileSync(sources, 'utf8')).toContain('Enabled: no\n')

      // remove keeps repo & key; purge removes both.
      execRelocated(removeScriptSource, 'after-remove.sh', root, ['remove'])
      expect(existsSync(join(root, 'usr/bin/orca-ide'))).toBe(false)
      expect(existsSync(sources)).toBe(true)
      expect(existsSync(keyring)).toBe(true)

      execRelocated(removeScriptSource, 'after-remove.sh', root, ['purge'])
      expect(existsSync(sources)).toBe(false)
      expect(existsSync(keyring)).toBe(false)
    })

    it('honors ORCA_ADD_REPOSITORY=0, skips custom/commented duplicates without overwriting keyring, and refuses symlinked destinations', () => {
      // Opted-out install + purge must preserve pre-existing unmanaged sources and keyring.
      const optOutRoot = createRepoTestRoot('deb')
      mkdirSync(join(optOutRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(optOutRoot, 'usr/share/keyrings'), { recursive: true })
      const optOutKey = join(optOutRoot, 'usr/share/keyrings/orca-ide.gpg')
      const optOutSources = join(optOutRoot, 'etc/apt/sources.list.d/orca-ide.sources')
      writeFileSync(optOutKey, 'ADMIN-KEY')
      writeFileSync(optOutSources, 'Types: deb\nURIs: https://mirror.example/apt\n')
      execRelocated(scriptSource, 'after-install.sh', optOutRoot, ['configure'], {
        ORCA_ADD_REPOSITORY: '0'
      })
      expect(readFileSync(optOutKey, 'utf8')).toBe('ADMIN-KEY')
      expect(readFileSync(optOutSources, 'utf8')).toContain('mirror.example')
      execRelocated(removeScriptSource, 'after-remove.sh', optOutRoot, ['purge'])
      expect(readFileSync(optOutKey, 'utf8')).toBe('ADMIN-KEY')
      expect(readFileSync(optOutSources, 'utf8')).toContain('mirror.example')

      // Existing custom source (active) must not create orca-ide.sources or overwrite keyring.
      const dupRoot = createRepoTestRoot('deb')
      mkdirSync(join(dupRoot, 'etc/apt/sources.list.d'), { recursive: true })
      writeFileSync(
        join(dupRoot, 'etc/apt/sources.list.d/custom.list'),
        'deb [signed-by=/usr/share/keyrings/orca-ide.gpg] https://downloads.orca.dev/apt stable main\n'
      )
      execRelocated(scriptSource, 'after-install.sh', dupRoot, ['configure'])
      expect(existsSync(join(dupRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(false)
      expect(existsSync(join(dupRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      // Commented-out custom source must also prevent creating a new enabled orca-ide.sources.
      const commentedRoot = createRepoTestRoot('deb')
      mkdirSync(join(commentedRoot, 'etc/apt/sources.list.d'), { recursive: true })
      writeFileSync(
        join(commentedRoot, 'etc/apt/sources.list.d/custom.list'),
        '# deb https://downloads.orca.dev/apt stable main\n'
      )
      execRelocated(scriptSource, 'after-install.sh', commentedRoot, ['configure'])
      expect(existsSync(join(commentedRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(false)
      expect(existsSync(join(commentedRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      // Admin-created orca-ide.list must survive install and purge untouched.
      const legacyListRoot = createRepoTestRoot('deb')
      mkdirSync(join(legacyListRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(legacyListRoot, 'usr/share/keyrings'), { recursive: true })
      const legacyList = join(legacyListRoot, 'etc/apt/sources.list.d/orca-ide.list')
      const legacyKey = join(legacyListRoot, 'usr/share/keyrings/orca-ide.gpg')
      writeFileSync(legacyList, 'deb https://downloads.orca.dev/apt stable main\n')
      writeFileSync(legacyKey, 'ADMIN-KEY')
      execRelocated(scriptSource, 'after-install.sh', legacyListRoot, ['configure'])
      expect(existsSync(join(legacyListRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(
        false
      )
      expect(readFileSync(legacyKey, 'utf8')).toBe('ADMIN-KEY')
      execRelocated(removeScriptSource, 'after-remove.sh', legacyListRoot, ['purge'])
      expect(existsSync(legacyList)).toBe(true)
      expect(readFileSync(legacyKey, 'utf8')).toBe('ADMIN-KEY')

      // Purge keeps keyring when another remaining source still references it.
      const sharedKeyRoot = createRepoTestRoot('deb')
      mkdirSync(join(sharedKeyRoot, 'etc/apt/sources.list.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', sharedKeyRoot, ['configure'])
      const sharedKey = join(sharedKeyRoot, 'usr/share/keyrings/orca-ide.gpg')
      writeFileSync(
        join(sharedKeyRoot, 'etc/apt/sources.list.d/extra.list'),
        `deb [signed-by=${sharedKey}] https://mirror.example/apt stable main\n`
      )
      execRelocated(removeScriptSource, 'after-remove.sh', sharedKeyRoot, ['purge'])
      expect(existsSync(join(sharedKeyRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)
      expect(existsSync(sharedKey)).toBe(true)

      // Custom mirror reusing our keyring path with an admin key must preserve ADMIN-KEY and skip registration.
      const customMirrorRoot = createRepoTestRoot('deb')
      mkdirSync(join(customMirrorRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(customMirrorRoot, 'usr/share/keyrings'), { recursive: true })
      const customMirrorKey = join(customMirrorRoot, 'usr/share/keyrings/orca-ide.gpg')
      writeFileSync(customMirrorKey, 'ADMIN-KEY')
      writeFileSync(
        join(customMirrorRoot, 'etc/apt/sources.list.d/custom.list'),
        `deb [signed-by=${customMirrorKey}] https://mirror.example/apt stable main\n`
      )
      execRelocated(scriptSource, 'after-install.sh', customMirrorRoot, ['configure'])
      expect(readFileSync(customMirrorKey, 'utf8')).toBe('ADMIN-KEY')
      expect(existsSync(join(customMirrorRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(
        false
      )

      // Existing unmanaged keyring with differing bytes (even without a source file) must be preserved.
      const unmanagedKeyRoot = createRepoTestRoot('deb')
      mkdirSync(join(unmanagedKeyRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(unmanagedKeyRoot, 'usr/share/keyrings'), { recursive: true })
      const unmanagedKey = join(unmanagedKeyRoot, 'usr/share/keyrings/orca-ide.gpg')
      writeFileSync(unmanagedKey, 'ADMIN-KEY')
      execRelocated(scriptSource, 'after-install.sh', unmanagedKeyRoot, ['configure'])
      expect(readFileSync(unmanagedKey, 'utf8')).toBe('ADMIN-KEY')
      expect(existsSync(join(unmanagedKeyRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(
        false
      )

      const symRoot = createRepoTestRoot('deb')
      mkdirSync(join(symRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(symRoot, 'usr/share/keyrings'), { recursive: true })
      writeFileSync(join(symRoot, 'victim'), 'UNTOUCHED')
      symlinkSync(join(symRoot, 'victim'), join(symRoot, 'usr/share/keyrings/orca-ide.gpg'))
      execRelocated(scriptSource, 'after-install.sh', symRoot, ['configure'])
      expect(readFileSync(join(symRoot, 'victim'), 'utf8')).toBe('UNTOUCHED')
      expect(existsSync(join(symRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)
    })

    it('restricts repo registration to stable versions and skips prerelease builds', () => {
      const rcRoot = createRepoTestRoot('deb', { version: '1.4.330-rc.1' })
      mkdirSync(join(rcRoot, 'etc/apt/sources.list.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', rcRoot, ['configure'])
      expect(existsSync(join(rcRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(false)
      expect(existsSync(join(rcRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      const stableRoot = createRepoTestRoot('deb', { version: '1.4.330' })
      mkdirSync(join(stableRoot, 'etc/apt/sources.list.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', stableRoot, ['configure'])
      expect(existsSync(join(stableRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(true)
      expect(existsSync(join(stableRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(true)
    })

    it('registers yum and zypper RPM repos, preserves unmanaged/commented repos and symlinked ancestors, and removes on final erase only', () => {
      const yumRoot = createRepoTestRoot('rpm')
      mkdirSync(join(yumRoot, 'etc/yum.repos.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', yumRoot, ['1'])

      const rpmKey = join(yumRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide')
      const yumRepo = join(yumRoot, 'etc/yum.repos.d/orca-ide.repo')
      expect(readFileSync(rpmKey, 'utf8')).toContain('V1')
      expect(mode(rpmKey)).toBe(0o644)
      expect(mode(yumRepo)).toBe(0o644)
      const yumText = readFileSync(yumRepo, 'utf8')
      expect(yumText).toContain('# Managed by Orca\n')
      expect(yumText).toContain('baseurl=https://downloads.orca.dev/rpm/stable\n')
      expect(yumText).toContain('gpgcheck=1\n')
      expect(yumText).toContain(`gpgkey=file://${rpmKey}\n`)

      // Upgrade (after-install 2 + after-remove 1): refresh key, preserve enabled=0, do not remove repo.
      writeFileSync(yumRepo, yumText.replace('enabled=1', 'enabled=0'))
      writeFileSync(
        join(yumRoot, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.asc'),
        '-----BEGIN PGP PUBLIC KEY BLOCK-----\nV2\n-----END PGP PUBLIC KEY BLOCK-----\n'
      )
      execRelocated(scriptSource, 'after-install.sh', yumRoot, ['2'])
      execRelocated(removeScriptSource, 'after-remove.sh', yumRoot, ['1'])
      expect(readFileSync(rpmKey, 'utf8')).toContain('V2')
      expect(readFileSync(yumRepo, 'utf8')).toContain('enabled=0')

      // Final erase (0) removes repo & key.
      execRelocated(removeScriptSource, 'after-remove.sh', yumRoot, ['0'])
      expect(existsSync(yumRepo)).toBe(false)
      expect(existsSync(rpmKey)).toBe(false)

      // Commented custom RPM repo prevents creating a new enabled orca-ide.repo.
      const commentedRpmRoot = createRepoTestRoot('rpm')
      mkdirSync(join(commentedRpmRoot, 'etc/yum.repos.d'), { recursive: true })
      writeFileSync(
        join(commentedRpmRoot, 'etc/yum.repos.d/custom.repo'),
        '[orca-custom]\n# baseurl=https://downloads.orca.dev/rpm/stable\n'
      )
      execRelocated(scriptSource, 'after-install.sh', commentedRpmRoot, ['1'])
      expect(existsSync(join(commentedRpmRoot, 'etc/yum.repos.d/orca-ide.repo'))).toBe(false)
      expect(existsSync(join(commentedRpmRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide'))).toBe(false)

      // Both /etc/yum.repos.d and /etc/zypp/repos.d populated: erase removes only the managed one.
      const dualRoot = createRepoTestRoot('rpm', { withZypper: true })
      mkdirSync(join(dualRoot, 'etc/zypp/repos.d'), { recursive: true })
      mkdirSync(join(dualRoot, 'etc/yum.repos.d'), { recursive: true })
      const unmanagedYumRepo = join(dualRoot, 'etc/yum.repos.d/orca-ide.repo')
      writeFileSync(unmanagedYumRepo, '[orca-admin]\nbaseurl=https://mirror.example/rpm\n')
      execRelocated(scriptSource, 'after-install.sh', dualRoot, ['1'])
      const zyppRepo = join(dualRoot, 'etc/zypp/repos.d/orca-ide.repo')
      expect(readFileSync(zyppRepo, 'utf8')).toContain('# Managed by Orca\n')
      expect(readFileSync(zyppRepo, 'utf8')).toContain('type=rpm-md\n')
      expect(readFileSync(zyppRepo, 'utf8')).toContain('autorefresh=1\n')
      execRelocated(removeScriptSource, 'after-remove.sh', dualRoot, ['0'])
      expect(existsSync(zyppRepo)).toBe(false)
      expect(existsSync(unmanagedYumRepo)).toBe(true)
      expect(existsSync(join(dualRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide'))).toBe(false)

      // Commented custom yum repo + ADMIN-KEY must prevent zypper install from creating zypp repo or overwriting key.
      const crossDirRpmRoot = createRepoTestRoot('rpm', { withZypper: true })
      mkdirSync(join(crossDirRpmRoot, 'etc/yum.repos.d'), { recursive: true })
      mkdirSync(join(crossDirRpmRoot, 'etc/zypp/repos.d'), { recursive: true })
      mkdirSync(join(crossDirRpmRoot, 'etc/pki/rpm-gpg'), { recursive: true })
      const crossDirKey = join(crossDirRpmRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide')
      writeFileSync(crossDirKey, 'ADMIN-KEY')
      writeFileSync(
        join(crossDirRpmRoot, 'etc/yum.repos.d/custom.repo'),
        `[orca-custom]\n# baseurl=https://downloads.orca.dev/rpm/stable\ngpgkey=file://${crossDirKey}\n`
      )
      execRelocated(scriptSource, 'after-install.sh', crossDirRpmRoot, ['1'])
      expect(existsSync(join(crossDirRpmRoot, 'etc/zypp/repos.d/orca-ide.repo'))).toBe(false)
      expect(readFileSync(crossDirKey, 'utf8')).toBe('ADMIN-KEY')

      // Symlinked /etc/zypp ancestor must be refused during erase even if repos.d beneath it is real.
      const symAncestorRoot = createRepoTestRoot('rpm', { withZypper: true })
      mkdirSync(join(symAncestorRoot, 'victim-zypp/repos.d'), { recursive: true })
      const victimRepo = join(symAncestorRoot, 'victim-zypp/repos.d/orca-ide.repo')
      writeFileSync(
        victimRepo,
        '# Managed by Orca\n[orca-ide]\nbaseurl=https://downloads.orca.dev/rpm/stable\n'
      )
      symlinkSync(join(symAncestorRoot, 'victim-zypp'), join(symAncestorRoot, 'etc/zypp'))
      execRelocated(removeScriptSource, 'after-remove.sh', symAncestorRoot, ['0'])
      expect(existsSync(victimRepo)).toBe(true)
    })

    it('preserves a pre-existing unmanaged key with matching bytes on first install and through purge/erase', () => {
      // Debian: pre-provisioned key with identical bytes and mode 0640 must stay untouched and skip registration.
      const debRoot = createRepoTestRoot('deb')
      mkdirSync(join(debRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(debRoot, 'usr/share/keyrings'), { recursive: true })
      const debFixtureBytes = readFileSync(
        join(debRoot, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.gpg')
      )
      const debKey = join(debRoot, 'usr/share/keyrings/orca-ide.gpg')
      writeFileSync(debKey, debFixtureBytes)
      chmodSync(debKey, 0o640)
      const debBefore = lstatSync(debKey)

      execRelocated(scriptSource, 'after-install.sh', debRoot, ['configure'])
      expect(lstatSync(debKey).ino).toBe(debBefore.ino)
      expect(mode(debKey)).toBe(0o640)
      expect(readFileSync(debKey)).toEqual(debFixtureBytes)
      expect(existsSync(join(debRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      execRelocated(removeScriptSource, 'after-remove.sh', debRoot, ['purge'])
      expect(existsSync(debKey)).toBe(true)
      expect(lstatSync(debKey).ino).toBe(debBefore.ino)
      expect(mode(debKey)).toBe(0o640)
      expect(readFileSync(debKey)).toEqual(debFixtureBytes)

      // RPM: pre-provisioned key with identical bytes and mode 0640 must stay untouched and skip registration.
      const rpmRoot = createRepoTestRoot('rpm')
      mkdirSync(join(rpmRoot, 'etc/yum.repos.d'), { recursive: true })
      mkdirSync(join(rpmRoot, 'etc/pki/rpm-gpg'), { recursive: true })
      const rpmFixtureBytes = readFileSync(
        join(rpmRoot, 'opt/Orca/resources/linux/packaging/orca-archive-keyring.asc')
      )
      const rpmKey = join(rpmRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide')
      writeFileSync(rpmKey, rpmFixtureBytes)
      chmodSync(rpmKey, 0o640)
      const rpmBefore = lstatSync(rpmKey)

      execRelocated(scriptSource, 'after-install.sh', rpmRoot, ['1'])
      expect(lstatSync(rpmKey).ino).toBe(rpmBefore.ino)
      expect(mode(rpmKey)).toBe(0o640)
      expect(readFileSync(rpmKey)).toEqual(rpmFixtureBytes)
      expect(existsSync(join(rpmRoot, 'etc/yum.repos.d/orca-ide.repo'))).toBe(false)

      execRelocated(removeScriptSource, 'after-remove.sh', rpmRoot, ['0'])
      expect(existsSync(rpmKey)).toBe(true)
      expect(lstatSync(rpmKey).ino).toBe(rpmBefore.ino)
      expect(mode(rpmKey)).toBe(0o640)
      expect(readFileSync(rpmKey)).toEqual(rpmFixtureBytes)
    })
  }
)
