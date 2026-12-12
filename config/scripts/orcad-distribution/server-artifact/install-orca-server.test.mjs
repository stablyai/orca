import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const installer = join(import.meta.dirname, 'install-orca-server.sh')
const homes = []

function write(path, content, mode) {
  writeFileSync(path, content, { mode })
}

function executable(path, body) {
  write(path, `#!/usr/bin/env bash\nset -eu\n${body}\n`, 0o700)
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'orca-server-installer-'))
  homes.push(home)
  const root = join(home, 'orca')
  const config = join(home, 'config')
  const shims = join(home, 'shims')
  const unitDir = join(home, '.config', 'systemd', 'user')
  mkdirSync(unitDir, { recursive: true })
  mkdirSync(shims)
  executable(join(shims, 'id'), 'printf "1000\\n"')
  executable(
    join(shims, 'uname'),
    'case "$1" in -s) echo Linux;; -m) echo x86_64;; *) exit 2;; esac'
  )
  return {
    home,
    root,
    config,
    shims,
    unit: join(unitDir, 'orca-serve.service'),
    current: join(root, 'current'),
    previous: join(root, 'previous'),
    release(version, body = 'exit 0') {
      const bin = join(root, 'releases', version, 'bin')
      mkdirSync(bin, { recursive: true })
      executable(join(bin, 'orca-ide'), body)
    },
    run(...args) {
      return this.runWithEnv({}, ...args)
    },
    runWithEnv(overrides, ...args) {
      return spawnSync('bash', [installer, ...args], {
        encoding: 'utf8',
        timeout: 44_000,
        env: {
          HOME: home,
          PATH: `${shims}:${process.env.PATH}`,
          XDG_CONFIG_HOME: config,
          XDG_STATE_HOME: join(home, 'state'),
          ORCA_SERVER_HOME: root,
          ORCA_BIN_DIR: join(home, 'bin'),
          FIXTURE: home,
          FIXTURE_PID: String(process.pid),
          FIXTURE_CGROUP: readFileSync('/proc/self/cgroup', 'utf8')
            .trim()
            .split('\n')[0]
            .split(':')
            .slice(2)
            .join(':'),
          ...overrides
        }
      })
    }
  }
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform !== 'linux')('standalone Orca server installer', () => {
  it('keeps the active version when the downloaded release fails verification', () => {
    const f = fixture()
    f.release('1.4.294')
    symlinkSync('releases/1.4.294', f.current)
    const asset = 'orca-server-linux-x64.tar.gz'
    writeFileSync(
      join(f.home, 'release.json'),
      JSON.stringify({
        tag_name: 'v1.4.295',
        assets: [
          {
            name: asset,
            browser_download_url: `https://github.com/stablyai/orca/releases/download/v1.4.295/${asset}`,
            digest: `sha256:${'0'.repeat(64)}`
          }
        ]
      })
    )
    executable(
      join(f.shims, 'curl'),
      [
        'while (($#)); do',
        '  case "$1" in -o) out=$2; shift;; https://*) url=$1;; esac',
        '  shift',
        'done',
        'case "$url" in',
        '  https://api.github.com/*) cp "$FIXTURE/release.json" "$out";;',
        '  https://github.com/*) printf "bad bytes" > "$out";;',
        '  *) exit 2;;',
        'esac'
      ].join('\n')
    )

    const result = f.run('--no-service', '--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Archive SHA256 mismatch')
    expect(readlinkSync(f.current)).toBe('releases/1.4.294')
    expect(existsSync(join(f.root, 'releases', '1.4.295'))).toBe(false)
  })

  it('rejects an incomplete cached release without switching the active link', () => {
    const f = fixture()
    f.release('1.4.294')
    symlinkSync('releases/1.4.294', f.current)
    mkdirSync(join(f.root, 'releases', '1.4.295'))
    const bin = join(f.home, 'bundle', 'bin')
    mkdirSync(bin, { recursive: true })
    executable(join(bin, 'orca-ide'), 'echo 1.4.295')
    const archive = join(f.home, 'release.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', f.home, 'bundle'])
    releaseMetadata(f, createHash('sha256').update(readFileSync(archive)).digest('hex'))

    const result = f.run('--no-service', '--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Incomplete cached release')
    expect(readlinkSync(f.current)).toBe('releases/1.4.294')
  })

  it(
    'restores the old service when the new runtime fails during a restart retry',
    { timeout: 48_000 },
    () => {
      const f = fixture()
      const originalUnit = '# original unit with local configuration\n'
      const options = join(f.root, '.service-options')
      serviceManager(f)
      f.release('1.4.294', serviceCli(true))
      f.release('1.4.295', serviceCli(false))
      symlinkSync('releases/1.4.294', f.current)
      symlinkSync('releases/1.4.293', f.previous)
      writeFileSync(f.unit, originalUnit)
      writeFileSync(options, '6768\n127.0.0.1\n127.0.0.1\n')
      writeFileSync(join(f.root, '.managed-service'), '')
      writeFileSync(join(f.home, 'activating'), '')
      releaseMetadata(f)

      const result = f.run('--version', '1.4.295')
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('The new Orca runtime did not become ready')
      expect(result.stderr).toContain('Previous Orca service is ready')
      expect(readlinkSync(f.current)).toBe('releases/1.4.294')
      expect(readlinkSync(f.previous)).toBe('releases/1.4.293')
      expect(readFileSync(f.unit, 'utf8')).toBe(originalUnit)
      expect(readFileSync(options, 'utf8')).toBe('6768\n127.0.0.1\n127.0.0.1\n')
      expect(existsSync(join(f.home, 'active'))).toBe(true)
    }
  )

  it('retries a stopped build after a crash brake without restarting a healthy same-version install', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)
    symlinkSync('releases/1.4.295', f.current)
    const originalUnit = '# preserve the existing unit\n'
    writeFileSync(f.unit, originalUnit)
    writeFileSync(join(f.root, '.managed-service'), '')
    writeFileSync(join(f.root, '.service-options'), '6768\n127.0.0.1\n127.0.0.1\n')
    const profile = join(f.config, 'orca')
    mkdirSync(profile, { recursive: true })
    const brake = join(profile, 'serve-supervisor-brake.json')
    writeFileSync(
      brake,
      '{"schemaVersion":1,"build":"fixture","failures":[],"gaveUp":{"at":1,"reason":"fixture"}}'
    )
    const active = join(f.home, 'active')
    writeFileSync(active, '')

    const healthy = f.run('--version', '1.4.295')
    expect(healthy.status, healthy.stderr).toBe(0)
    expect(healthy.stdout).toContain('no restart')
    expect(existsSync(brake)).toBe(true)
    expect(existsSync(join(f.home, 'service-actions'))).toBe(false)

    rmSync(active)
    const retry = f.runWithEnv({ BLOCK_ON_BRAKE: '1' }, '--version', '1.4.295')
    expect(retry.status, retry.stderr).toBe(0)
    expect(existsSync(brake)).toBe(false)
    expect(existsSync(active)).toBe(true)
    expect(readFileSync(f.unit, 'utf8')).toBe(originalUnit)
  })

  it('refuses a custom profile before touching an unrelated user unit', () => {
    const f = fixture()
    writeFileSync(f.unit, 'existing unmanaged unit')
    const result = f.runWithEnv({ ORCA_USER_DATA_PATH: join(f.home, 'other-profile') })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Custom ORCA_USER_DATA_PATH')
    expect(readFileSync(f.unit, 'utf8')).toBe('existing unmanaged unit')
    expect(existsSync(f.current)).toBe(false)
  })

  it('does not publish the failed target when renaming the current link fails', () => {
    const f = fixture()
    f.release('1.4.294')
    f.release('1.4.295')
    symlinkSync('releases/1.4.294', f.current)
    symlinkSync('releases/1.4.293', f.previous)
    releaseMetadata(f)
    executable(
      join(f.shims, 'mv'),
      [
        'if [[ ${!#} == "$FIXTURE/orca/current" && ! -f $FIXTURE/rename-failed ]]; then',
        '  touch "$FIXTURE/rename-failed"; exit 1',
        'fi',
        'exec /bin/mv "$@"'
      ].join('\n')
    )

    const result = f.run('--no-service', '--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(readlinkSync(f.current)).toBe('releases/1.4.294')
    expect(readlinkSync(f.previous)).toBe('releases/1.4.293')
  })

  it('backs up a relocated profile and accepts equivalent config paths', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.294', serviceCli(true))
    f.release('1.4.295', serviceCli(true))
    symlinkSync('releases/1.4.294', f.current)
    writeFileSync(f.unit, '# keep local edits\n')
    writeFileSync(join(f.root, '.service-options'), '6768\n127.0.0.1\n127.0.0.1\n')
    writeFileSync(join(f.root, '.managed-service'), '')
    const config = join(f.home, 'relocated-config')
    const profile = join(f.home, 'relocated-profile')
    mkdirSync(config)
    mkdirSync(profile)
    symlinkSync(config, f.config)
    symlinkSync(profile, join(config, 'orca'))
    writeFileSync(join(profile, 'sample.txt'), 'dummy profile data')
    writeFileSync(join(f.home, 'outside.txt'), 'outside')
    symlinkSync('../outside.txt', join(profile, 'nested-link'))
    releaseMetadata(f)

    const result = f.run('--version', '1.4.295')
    expect(result.status, result.stderr).toBe(0)
    const backups = join(f.home, 'state', 'orca-server-installer', 'backups')
    const archive = join(backups, readdirSync(backups)[0])
    expect(execFileSync('tar', ['-xOzf', archive, 'orca/sample.txt'], { encoding: 'utf8' })).toBe(
      'dummy profile data'
    )
    expect(execFileSync('tar', ['-tvzf', archive], { encoding: 'utf8' })).toContain(
      'orca/nested-link -> ../outside.txt'
    )
    expect(readFileSync(f.unit, 'utf8')).toBe('# keep local edits\n')
  })

  it('does not touch a manual unit when the current link fails before publication', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)
    executable(
      join(f.shims, 'mv'),
      [
        'if [[ ${!#} == "$FIXTURE/orca/current" ]]; then',
        '  echo manual > "$HOME/.config/systemd/user/orca-serve.service"; exit 1',
        'fi',
        'exec /bin/mv "$@"'
      ].join('\n')
    )

    expect(f.run('--version', '1.4.295').status).toBe(1)
    expect(readFileSync(f.unit, 'utf8')).toBe('manual\n')
    expect(existsSync(join(f.home, 'service-actions'))).toBe(false)
  })

  it('does not replace a manual unit published after the initial check', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)
    executable(
      join(f.shims, 'ln'),
      [
        'if [[ ${!#} == "$HOME/.config/systemd/user/orca-serve.service" ]]; then',
        '  echo manual > "$HOME/.config/systemd/user/orca-serve.service"',
        'fi',
        'exec /bin/ln "$@"'
      ].join('\n')
    )

    const result = f.run('--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('refusing to replace it')
    expect(readFileSync(f.unit, 'utf8')).toBe('manual\n')
    expect(existsSync(join(f.home, 'service-actions'))).toBe(false)
    expect(existsSync(f.current)).toBe(false)
  })

  it('removes its own unit when starting it fails', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)
    const result = f.runWithEnv({ FAIL_START: 'own' }, '--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(existsSync(f.unit)).toBe(false)
    expect(existsSync(f.current)).toBe(false)
    expect(existsSync(join(f.root, '.managed-service'))).toBe(false)
  })

  it('leaves a manual rewrite alone when starting the published unit fails', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)
    const result = f.runWithEnv({ FAIL_START: 'manual' }, '--version', '1.4.295')
    expect(result.status).toBe(1)
    expect(readFileSync(f.unit, 'utf8')).toBe('manual\n')
    expect(readFileSync(join(f.home, 'service-actions'), 'utf8')).toBe('start\n')
  })

  it('installs a new unit and commits only after the runtime is ready', () => {
    const f = fixture()
    serviceManager(f)
    f.release('1.4.295', serviceCli(true))
    releaseMetadata(f)

    const result = f.run('--version', '1.4.295')
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(readlinkSync(f.current)).toBe('releases/1.4.295')
    expect(existsSync(join(f.root, '.managed-service'))).toBe(true)
  })
})

function releaseMetadata(f, hash) {
  const asset = 'orca-server-linux-x64.tar.gz'
  writeFileSync(
    join(f.home, 'release.json'),
    JSON.stringify({
      tag_name: 'v1.4.295',
      assets: [
        {
          name: asset,
          browser_download_url: `https://github.com/stablyai/orca/releases/download/v1.4.295/${asset}`,
          ...(hash ? { digest: `sha256:${hash}` } : {})
        }
      ]
    })
  )
  executable(
    join(f.shims, 'curl'),
    [
      'while (($#)); do',
      '  case "$1" in -o) out=$2; shift;; https://api.github.com/*) api=1;; esac',
      '  shift',
      'done',
      'if [[ ${api:-0} == 1 ]]; then cp "$FIXTURE/release.json" "$out";',
      'else cp "$FIXTURE/release.tar.gz" "$out"; fi'
    ].join('\n')
  )
}

function serviceCli(ready) {
  return [
    'if [[ $1 == status ]]; then',
    `  printf '{"result":{"app":{"pid":%s},"runtime":{"state":"${ready ? 'ready' : 'starting'}","reachable":true}}}\\n' "$FIXTURE_PID"`,
    'elif [[ " $* " == *" --dry-run "* ]]; then',
    '  [[ -x $0 ]]',
    '  printf \'{"result":{"dryRun":true,"name":"orca-serve.service","manager":"systemd","content":"# rendered by Orca\\\\n","unitPath":"%s/.config/systemd/user/orca-serve.service"}}\\n\' "$HOME"',
    'else',
    '  exit 2',
    'fi'
  ].join('\n')
}

function serviceManager(f) {
  executable(
    join(f.shims, 'systemctl'),
    [
      'unit="$HOME/.config/systemd/user/orca-serve.service"',
      'case "$2" in',
      '  show) case "$5" in',
      '    LoadState) if [[ -f $unit ]]; then echo loaded; else echo not-found; exit 1; fi;;',
      '    FragmentPath) echo "$unit";;',
      '    ExecStart) printf "{ path=%s/orca/current/bin/orca-ide ; }\\n" "$HOME";;',
      '    Environment) printf "ORCA_USER_DATA_PATH=%s/config/orca\\n" "$HOME";;',
      '    ActiveState) if [[ -f $FIXTURE/active ]]; then echo active; elif [[ -f $FIXTURE/activating ]]; then echo activating; else echo inactive; fi;;',
      '    ControlGroup) echo "$FIXTURE_CGROUP";;',
      '    *) exit 2;;',
      '  esac;;',
      '  is-active) [[ -f $FIXTURE/active ]];;',
      '  stop) echo stop >> "$FIXTURE/service-actions"; rm -f "$FIXTURE/active" "$FIXTURE/activating";;',
      '  start) echo start >> "$FIXTURE/service-actions"',
      '    case "${FAIL_START:-}" in manual) echo manual > "$unit"; exit 1;; own) exit 1;; esac',
      '    if [[ ${BLOCK_ON_BRAKE:-} == 1 && -f $FIXTURE/config/orca/serve-supervisor-brake.json ]]; then exit 1; fi',
      '    touch "$FIXTURE/active";;',
      '  show-environment|daemon-reload|enable|disable) exit 0;;',
      '  *) exit 2;;',
      'esac'
    ].join('\n')
  )
}
