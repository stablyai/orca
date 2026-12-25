import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEGACY_WSL_AUTH_LOOK_ARGS, LEGACY_WSL_AUTH_LOOK_SCRIPT } from './legacy-wsl-auth-look'

const ROOT = '.local/share/orca/codex-runtime-home'
const MARKER = `${ROOT}/direct-home-auth-drain-v1.json`
let home = ''

const put = (path: string): void => {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), 'not a real sign-in')
}
const answer = (HOME = home): string =>
  spawnSync('/bin/sh', ['-c', LEGACY_WSL_AUTH_LOOK_SCRIPT, 'sh', ...LEGACY_WSL_AUTH_LOOK_ARGS], {
    env: { HOME, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 10_000
  }).stdout.trim()

describe.skipIf(process.platform === 'win32')('the look into a distro', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca auth look '))
  })
  afterEach(() => {
    execFileSync('chmod', ['-R', 'u+rwx', home])
    rmSync(home, { recursive: true, force: true })
  })

  it('finds nothing without the retired homes, or after a finished drain', () => {
    expect(answer()).toBe('ORCA_NO_LEGACY_SIGN_IN')
    put(`${ROOT}/home/config.toml`)
    put(MARKER)
    put(`${MARKER}.orca-drain-session-watermark`)
    expect(answer()).toBe('ORCA_NO_LEGACY_SIGN_IN')
  })

  it.each([
    `${ROOT}/home/auth.json`,
    `${ROOT}/active/wsl/home/auth.json`,
    `${MARKER}.orca-drain-source`,
    `${MARKER}.orca-drain-live-source`,
    `${MARKER}.orca-drain-destination`,
    `${MARKER}.orca-drain-destination-path`,
    `${MARKER}.orca-drain-session-links`,
    `${MARKER}.orca-drain-session-commit`,
    `${MARKER}.orca-drain-session-stage/part`
  ])('finds %s', (path) => {
    put(path)
    put(MARKER)
    expect(answer()).toBe('ORCA_LEGACY_SIGN_IN_LEFT')
  })

  it('proves nothing where a link leads nowhere or $HOME is missing', () => {
    mkdirSync(join(home, ROOT), { recursive: true })
    symlinkSync(join(home, 'gone'), join(home, ROOT, 'home'))
    expect(answer()).toBe('')
    expect(answer(join(home, 'gone'))).toBe('')
    expect(answer('')).toBe('')
  })

  it.skipIf(process.getuid?.() === 0)('proves nothing about a folder it may not enter', () => {
    put(`${ROOT}/home/auth.json`)
    chmodSync(join(home, ROOT), 0)
    expect(answer()).toBe('')
  })
})
