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
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const scriptPath = join(
  import.meta.dirname,
  '../../../../resources/linux/packaging/after-install.sh'
)
const scriptSource = readFileSync(scriptPath, 'utf8')
const removeScriptSource = readFileSync(join(dirname(scriptPath), 'after-remove.sh'), 'utf8')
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
const has = (r, rel) => existsSync(join(r, rel))
const hasAll = (r, rels) => rels.map((rel) => has(r, rel))
const read = (r, rel) => readFileSync(join(r, rel), 'utf8')
const put = (r, rel, content, m) => {
  const p = join(r, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, content)
  if (m !== undefined) {
    chmodSync(p, m)
  }
}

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

const [APT_D, YUM_D, ZYPP_D] = ['etc/apt/sources.list.d', 'etc/yum.repos.d', 'etc/zypp/repos.d']
const [DEB_KEY, DEB_SRC] = ['usr/share/keyrings/orca-ide.gpg', `${APT_D}/orca-ide.sources`]
const [RPM_KEY, YUM_REPO] = ['etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide', `${YUM_D}/orca-ide.repo`]
const ZYPP_REPO = `${ZYPP_D}/orca-ide.repo`
const PKG_DIR = 'opt/Orca/resources/linux/packaging'
const [PKG_GPG, PKG_ASC] = [
  `${PKG_DIR}/orca-archive-keyring.gpg`,
  `${PKG_DIR}/orca-archive-keyring.asc`
]
const [APT_URL, RPM_URL] = [
  'https://downloads.orca.dev/apt',
  'https://downloads.orca.dev/rpm/stable'
]
const PGP = (v) =>
  `-----BEGIN PGP PUBLIC KEY BLOCK-----\n${v}\n-----END PGP PUBLIC KEY BLOCK-----\n`
const RELOC_STR =
  '/opt /usr/bin/orca-ide /usr/share/keyrings /etc/apt /etc/pki /etc/yum.repos.d /etc/zypp/repos.d'

function mkRoot(pkgType, { zypper = false, version = '1.4.330', dirs = [] } = {}) {
  const r = mkdtempSync(join(tmpdir(), 'orca-repo-packaging-'))
  roots.push(r)
  const makeDir = (d) => mkdirSync(join(r, d), { recursive: true })
  ;['usr/bin', 'usr/share', 'etc', ...dirs].forEach(makeDir)
  const cfg = `#!/bin/sh\necho "apt_source_parts='${r}/${APT_D}/'"\necho "apt_sources_list='${r}/etc/apt/sources.list'"\n`
  const seed = [
    ['opt/Orca/resources/bin/orca-ide', '#!/bin/sh\n', 0o755],
    ['opt/Orca/resources/package-type', `${pkgType}\n`],
    ['opt/Orca/resources/app.asar.unpacked/out/package.json', JSON.stringify({ version })],
    [PKG_GPG, 'GPG-KEY-V1'],
    [PKG_ASC, PGP('V1')],
    ['mock-bin/apt-config', cfg, 0o755],
    ['mock-bin/dpkg', '#!/bin/sh\necho amd64\n', 0o755],
    ...(zypper ? [['mock-bin/zypper', '#!/bin/sh\nexit 0\n', 0o755]] : [])
  ]
  seed.forEach(([rel, body, m]) => put(r, rel, body, m))
  return r
}

function runScript(source, name, r, args = [], env = {}) {
  const script = join(r, name)
  const body = RELOC_STR.split(' ').reduce((s, p) => s.replaceAll(p, `${r}${p}`), source)
  writeFileSync(script, body)
  const PATH = `${join(r, 'mock-bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`
  execFileSync('bash', [script, ...args], { env: { ...process.env, PATH, ...env } })
}

const install = (r, args, env) => runScript(scriptSource, 'after-install.sh', r, args, env)
const remove = (r, args) => runScript(removeScriptSource, 'after-remove.sh', r, args)
const hasLines = (txt, lines) => lines.forEach((l) => expect(txt).toContain(`${l}\n`))
const modes = (r, rels) => rels.map((rel) => mode(join(r, rel)))

describe.skipIf(process.platform === 'win32')('repo registration & cleanup lifecycle', () => {
  it('registers DEB822 & RPM repos, refreshes keys on upgrade, cleans up on purge/erase only', () => {
    const r = mkRoot('deb', { dirs: [APT_D] })
    install(r, ['configure'])
    expect(read(r, DEB_KEY)).toBe('GPG-KEY-V1')
    expect(modes(r, [DEB_KEY, DEB_SRC])).toEqual([0o644, 0o644])
    const src = read(r, DEB_SRC)
    hasLines(src, ['# Managed by Orca', 'Types: deb', `URIs: ${APT_URL}`, 'Suites: stable'])
    hasLines(src, ['Components: main', 'Architectures: amd64', `Signed-By: ${join(r, DEB_KEY)}`])
    put(r, DEB_SRC, `${src}Enabled: no\n`)
    put(r, PKG_GPG, 'GPG-KEY-V2')
    install(r, ['configure'])
    expect(read(r, DEB_KEY)).toBe('GPG-KEY-V2')
    expect(read(r, DEB_SRC)).toContain('Enabled: no\n')
    remove(r, ['remove'])
    expect(hasAll(r, ['usr/bin/orca-ide', DEB_SRC, DEB_KEY])).toEqual([false, true, true])
    remove(r, ['purge'])
    expect(hasAll(r, [DEB_SRC, DEB_KEY])).toEqual([false, false])

    const yum = mkRoot('rpm', { dirs: [YUM_D] })
    install(yum, ['1'])
    expect(read(yum, RPM_KEY)).toContain('V1')
    expect(modes(yum, [RPM_KEY, YUM_REPO])).toEqual([0o644, 0o644])
    const txt = read(yum, YUM_REPO)
    const gpg = `gpgkey=file://${join(yum, RPM_KEY)}`
    hasLines(txt, ['# Managed by Orca', `baseurl=${RPM_URL}`, 'gpgcheck=1', gpg])
    put(yum, YUM_REPO, txt.replace('enabled=1', 'enabled=0'))
    put(yum, PKG_ASC, PGP('V2'))
    install(yum, ['2'])
    remove(yum, ['1'])
    expect(read(yum, RPM_KEY)).toContain('V2')
    expect(read(yum, YUM_REPO)).toContain('enabled=0')
    remove(yum, ['0'])
    expect(hasAll(yum, [YUM_REPO, RPM_KEY])).toEqual([false, false])
  })

  it('honors opt-out, skips duplicate/commented/legacy/custom-key/symlink setups, keeps shared keys', () => {
    const [C, L] = [`${APT_D}/custom.list`, `${APT_D}/orca-ide.list`]
    const optOut = { [DEB_KEY]: 'ADMIN', [DEB_SRC]: 'URIs: https://m.ex/apt\n' }
    const guards = [
      [optOut, { ORCA_ADD_REPOSITORY: '0' }, 'm.ex'],
      [{ [C]: `deb [signed-by=/${DEB_KEY}] ${APT_URL} stable main\n` }],
      [{ [C]: `# deb ${APT_URL} stable main\n` }],
      [{ [L]: `deb ${APT_URL} stable main\n`, [DEB_KEY]: 'ADMIN' }, undefined, null, L],
      [{ [DEB_KEY]: 'ADMIN', [C]: 'deb [signed-by=__K__] https://m.ex/apt stable main\n' }],
      [{ [DEB_KEY]: 'ADMIN' }]
    ]
    for (const [files, env, needle, keep] of guards) {
      const r = mkRoot('deb', { dirs: [APT_D] })
      Object.entries(files).forEach(([k, b]) => put(r, k, b.replaceAll('__K__', join(r, DEB_KEY))))
      install(r, ['configure'], env)
      expect(needle ? read(r, DEB_SRC).includes(needle) : !has(r, DEB_SRC)).toBe(true)
      expect(files[DEB_KEY] ? read(r, DEB_KEY) : has(r, DEB_KEY)).toBe(files[DEB_KEY] ?? false)
      if (needle || keep) {
        remove(r, ['purge'])
        expect(read(r, DEB_KEY)).toBe(files[DEB_KEY])
        expect(needle ? read(r, DEB_SRC).includes(needle) : has(r, keep)).toBe(true)
      }
    }

    const sym = mkRoot('deb', { dirs: [APT_D, 'usr/share/keyrings'] })
    put(sym, 'victim', 'UNTOUCHED')
    symlinkSync(join(sym, 'victim'), join(sym, DEB_KEY))
    install(sym, ['configure'])
    expect([read(sym, 'victim'), has(sym, DEB_SRC)]).toEqual(['UNTOUCHED', false])

    for (const [keyRef, keepKey] of [
      [DEB_KEY, true],
      ['usr/share/keyrings/./orca-ide.gpg', true],
      ['/different/orca-ide.gpg', false]
    ]) {
      const r = mkRoot('deb', { dirs: [APT_D] })
      install(r, ['configure'])
      const refPath = keyRef.startsWith('/') ? keyRef : `${r}/${keyRef}`
      put(r, `${APT_D}/extra.list`, `deb [signed-by=${refPath}] https://m.ex/apt stable main\n`)
      remove(r, ['purge'])
      expect(hasAll(r, [DEB_SRC, DEB_KEY])).toEqual([false, keepKey])
    }

    const rpm = mkRoot('rpm', { dirs: [YUM_D] })
    install(rpm, ['1'])
    const keyUri = `file://${rpm}/etc/pki/rpm-gpg/./RPM-GPG-KEY-orca-ide`
    put(rpm, `${YUM_D}/extra.repo`, `[m]\nbaseurl=https://m.ex/rpm\ngpgkey=${keyUri}\n`)
    remove(rpm, ['0'])
    expect(hasAll(rpm, [YUM_REPO, RPM_KEY])).toEqual([false, true])

    const cmt = mkRoot('rpm', { dirs: [YUM_D] })
    put(cmt, `${YUM_D}/custom.repo`, `[orca-custom]\n# baseurl=${RPM_URL}\n`)
    install(cmt, ['1'])
    expect(hasAll(cmt, [YUM_REPO, RPM_KEY])).toEqual([false, false])

    const dual = mkRoot('rpm', { zypper: true, dirs: [ZYPP_D, YUM_D] })
    put(dual, YUM_REPO, '[orca-admin]\nbaseurl=https://m.ex/rpm\n')
    install(dual, ['1'])
    hasLines(read(dual, ZYPP_REPO), ['# Managed by Orca', 'type=rpm-md', 'autorefresh=1'])
    remove(dual, ['0'])
    expect(hasAll(dual, [ZYPP_REPO, YUM_REPO, RPM_KEY])).toEqual([false, true, false])

    const cross = mkRoot('rpm', { zypper: true, dirs: [YUM_D, ZYPP_D] })
    put(cross, RPM_KEY, 'ADMIN-KEY')
    put(
      cross,
      `${YUM_D}/custom.repo`,
      `[c]\n# baseurl=${RPM_URL}\ngpgkey=file://${join(cross, RPM_KEY)}\n`
    )
    install(cross, ['1'])
    expect([has(cross, ZYPP_REPO), read(cross, RPM_KEY)]).toEqual([false, 'ADMIN-KEY'])

    const symAnc = mkRoot('rpm', { zypper: true })
    const victimRel = 'victim-zypp/repos.d/orca-ide.repo'
    put(symAnc, victimRel, `# Managed by Orca\n[orca-ide]\nbaseurl=${RPM_URL}\n`)
    symlinkSync(join(symAnc, 'victim-zypp'), join(symAnc, 'etc/zypp'))
    remove(symAnc, ['0'])
    expect(has(symAnc, victimRel)).toBe(true)
  })

  it('gates on stable versions, rolls back keys on write failure, preserves matching pre-existing keys', () => {
    for (const [version, exp] of [
      ['1.4.330-rc.1', false],
      ['1.4.330', true]
    ]) {
      const r = mkRoot('deb', { version, dirs: [APT_D] })
      install(r, ['configure'])
      expect(hasAll(r, [DEB_KEY, DEB_SRC])).toEqual([exp, exp])
    }
    const realMktemp = execFileSync('which', ['mktemp'], { encoding: 'utf8' }).trim()
    const rollbacks = [
      ['deb', ['configure'], DEB_SRC, DEB_KEY, false],
      ['rpm', ['1'], YUM_REPO, RPM_KEY, false],
      ['rpm', ['1'], ZYPP_REPO, RPM_KEY, true]
    ]
    for (const [pkg, args, repo, key, zypper] of rollbacks) {
      const r = mkRoot(pkg, { zypper, dirs: [dirname(repo)] })
      const sh = `#!/bin/sh\ncase "$1" in "${join(r, dirname(repo))}"/*) exit 1 ;; esac\nexec "${realMktemp}" "$@"\n`
      put(r, 'mock-bin/mktemp', sh, 0o755)
      install(r, args)
      expect(hasAll(r, [repo, key])).toEqual([false, false])
      rmSync(join(r, 'mock-bin/mktemp'))
      install(r, args)
      expect(hasAll(r, [repo, key])).toEqual([true, true])
    }
    const preKeys = [
      ['deb', ['configure'], ['purge'], DEB_SRC, DEB_KEY, PKG_GPG],
      ['rpm', ['1'], ['0'], YUM_REPO, RPM_KEY, PKG_ASC]
    ]
    for (const [pkg, iA, rA, repo, k, s] of preKeys) {
      const r = mkRoot(pkg, { dirs: [dirname(repo)] })
      const bytes = readFileSync(join(r, s))
      const key = join(r, k)
      put(r, k, bytes, 0o640)
      const before = [lstatSync(key).ino, 0o640, bytes]
      const snap = () => [lstatSync(key).ino, mode(key), readFileSync(key)]
      install(r, iA)
      expect([has(r, repo), ...snap()]).toEqual([false, ...before])
      remove(r, rA)
      expect([existsSync(key), ...snap()]).toEqual([true, ...before])
    }
  })
})
