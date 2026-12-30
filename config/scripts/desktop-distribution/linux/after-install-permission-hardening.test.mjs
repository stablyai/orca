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

function createRepoTestRoot(packageType, { withZypper = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-repo-packaging-'))
  roots.push(root)
  mkdirSync(join(root, 'opt/Orca/resources/bin'), { recursive: true })
  mkdirSync(join(root, 'opt/Orca/resources/linux/packaging'), { recursive: true })
  mkdirSync(join(root, 'usr/bin'), { recursive: true })
  mkdirSync(join(root, 'usr/share'), { recursive: true })
  mkdirSync(join(root, 'etc'), { recursive: true })
  const mockBin = join(root, 'mock-bin')
  mkdirSync(mockBin, { recursive: true })

  writeFileSync(join(root, 'opt/Orca/resources/bin/orca-ide'), '#!/bin/sh\n')
  chmodSync(join(root, 'opt/Orca/resources/bin/orca-ide'), 0o755)
  writeFileSync(join(root, 'opt/Orca/resources/package-type'), `${packageType}\n`)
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

    it('honors ORCA_ADD_REPOSITORY=0, skips duplicates, and refuses symlinked keyring/repo destinations', () => {
      const optOutRoot = createRepoTestRoot('deb')
      mkdirSync(join(optOutRoot, 'etc/apt/sources.list.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', optOutRoot, ['configure'], {
        ORCA_ADD_REPOSITORY: '0'
      })
      expect(existsSync(join(optOutRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(false)
      expect(existsSync(join(optOutRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      const dupRoot = createRepoTestRoot('deb')
      mkdirSync(join(dupRoot, 'etc/apt/sources.list.d'), { recursive: true })
      writeFileSync(
        join(dupRoot, 'etc/apt/sources.list.d/custom.list'),
        'deb [signed-by=/usr/share/keyrings/orca-ide.gpg] https://downloads.orca.dev/apt stable main\n'
      )
      execRelocated(scriptSource, 'after-install.sh', dupRoot, ['configure'])
      expect(existsSync(join(dupRoot, 'usr/share/keyrings/orca-ide.gpg'))).toBe(true)
      expect(existsSync(join(dupRoot, 'etc/apt/sources.list.d/orca-ide.sources'))).toBe(false)

      const symRoot = createRepoTestRoot('deb')
      mkdirSync(join(symRoot, 'etc/apt/sources.list.d'), { recursive: true })
      mkdirSync(join(symRoot, 'usr/share/keyrings'), { recursive: true })
      writeFileSync(join(symRoot, 'victim'), 'UNTOUCHED')
      symlinkSync(join(symRoot, 'victim'), join(symRoot, 'usr/share/keyrings/orca-ide.gpg'))
      execRelocated(scriptSource, 'after-install.sh', symRoot, ['configure'])
      expect(readFileSync(join(symRoot, 'victim'), 'utf8')).toBe('UNTOUCHED')
    })

    it('registers yum and zypper RPM repos, preserves edits across upgrades, and removes on final erase only', () => {
      const yumRoot = createRepoTestRoot('rpm')
      mkdirSync(join(yumRoot, 'etc/yum.repos.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', yumRoot, ['1'])

      const rpmKey = join(yumRoot, 'etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide')
      const yumRepo = join(yumRoot, 'etc/yum.repos.d/orca-ide.repo')
      expect(readFileSync(rpmKey, 'utf8')).toContain('V1')
      expect(mode(rpmKey)).toBe(0o644)
      expect(mode(yumRepo)).toBe(0o644)
      const yumText = readFileSync(yumRepo, 'utf8')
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

      // openSUSE/zypper host writes /etc/zypp/repos.d/orca-ide.repo.
      const zyppRoot = createRepoTestRoot('rpm', { withZypper: true })
      mkdirSync(join(zyppRoot, 'etc/zypp/repos.d'), { recursive: true })
      execRelocated(scriptSource, 'after-install.sh', zyppRoot, ['1'])
      const zyppRepo = join(zyppRoot, 'etc/zypp/repos.d/orca-ide.repo')
      expect(readFileSync(zyppRepo, 'utf8')).toContain('type=rpm-md\n')
      expect(readFileSync(zyppRepo, 'utf8')).toContain('autorefresh=1\n')
      execRelocated(removeScriptSource, 'after-remove.sh', zyppRoot, ['0'])
      expect(existsSync(zyppRepo)).toBe(false)
    })
  }
)
