import { spawnSync } from 'node:child_process'
import {
  existsSync,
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
import { afterEach, describe, expect, it } from 'vitest'

const installer = join(import.meta.dirname, 'install-orca-server.sh')
const homes = []

function write(path, content, mode) {
  writeFileSync(path, content, { mode })
}

function executable(path, body) {
  write(path, '#!/usr/bin/env bash\nset -eu\n' + body + '\n', 0o700)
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
    shims,
    unitDir,
    current: join(root, 'current'),
    previous: join(root, 'previous'),
    release(version, body = 'exit 0') {
      const bin = join(root, 'releases', version, 'bin')
      mkdirSync(bin, { recursive: true })
      executable(join(bin, 'orca-ide'), body)
    },
    run(...args) {
      return spawnSync('bash', [installer, ...args], {
        encoding: 'utf8',
        timeout: 10_000,
        env: {
          HOME: home,
          PATH: shims + ':' + process.env.PATH,
          XDG_CONFIG_HOME: config,
          XDG_STATE_HOME: join(home, 'state'),
          ORCA_SERVER_HOME: root,
          ORCA_BIN_DIR: join(home, 'bin'),
          FIXTURE: home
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
            browser_download_url:
              'https://github.com/stablyai/orca/releases/download/v1.4.295/' + asset,
            digest: 'sha256:' + '0'.repeat(64)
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

  it('restores the active and previous versions when the target service fails to start', () => {
    const f = fixture()
    f.release('1.4.295', 'echo restored >> "$FIXTURE/service.log"')
    f.release('1.4.294', 'echo failed >> "$FIXTURE/service.log"; exit 1')
    symlinkSync('releases/1.4.295', f.current)
    symlinkSync('releases/1.4.294', f.previous)
    writeFileSync(join(f.unitDir, 'orca-serve.service'), '')
    writeFileSync(join(f.root, '.managed-service'), '')
    executable(
      join(f.shims, 'systemctl'),
      [
        'case "$2" in',
        '  show) echo "$FIXTURE/orca/current/bin/orca-ide";;',
        '  show-environment|stop) exit 0;;',
        '  *) exit 2;;',
        'esac'
      ].join('\n')
    )

    const result = f.run('--rollback')
    expect(result.status).toBe(1)
    expect(readlinkSync(f.current)).toBe('releases/1.4.295')
    expect(readlinkSync(f.previous)).toBe('releases/1.4.294')
    expect(readFileSync(join(f.home, 'service.log'), 'utf8').trim().split('\n')).toEqual([
      'failed',
      'restored'
    ])
  })
})
