import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LEGACY_WSL_AUTH_LOOK_ARGS, LEGACY_WSL_AUTH_LOOK_SCRIPT } from './legacy-wsl-auth-look'
import { MARKER_PRESENT_EXIT } from './legacy-wsl-runtime-auth-drain-exit-codes'
import { INSPECT_LEGACY_AUTH_SCRIPT } from './legacy-wsl-runtime-auth-drain-scripts'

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
    put(`${MARKER}.orca-drain-session-watermark.123`)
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
    `${MARKER}.orca-drain-session-stage/part`,
    `${ROOT}/home/auth.json.orca-drain-source-123`,
    `${MARKER}.orca-drain-source-123`,
    `${MARKER}.orca-drain-destination-path-123`
  ])('finds %s', (path) => {
    put(path)
    put(MARKER)
    expect(answer()).toBe('ORCA_LEGACY_SIGN_IN_LEFT')
  })

  it("removes a killed clean-up's files, but not a running one's", () => {
    const paths = [`${ROOT}/home`, `${ROOT}/active/wsl/home`, MARKER].map((path) =>
      join(home, path)
    )
    const running = spawn('/bin/sh', ['-c', 'read -r _', 'sh', ...paths])
    const killed = spawnSync('/bin/sh', ['-c', ':']).pid
    const filesOf = (pid: number | undefined): string[] => [
      `${ROOT}/home/auth.json.orca-drain-source-${pid}`,
      `${MARKER}.orca-drain-source-${pid}`,
      `${MARKER}.orca-drain-destination-path-${pid}`
    ]
    try {
      ;[MARKER, ...filesOf(running.pid), ...filesOf(killed), ...filesOf(process.pid)].forEach(put)
      const isThere = (path: string): boolean => existsSync(join(home, path))
      // Without its command line, a live clean-up can't be told from another process.
      const noTr = mkdtempSync(join(home, 'no-tr-'))
      writeFileSync(join(noTr, 'tr'), '#!/bin/sh\nexit 127\n', { mode: 0o755 })
      spawnSync('/bin/sh', ['-c', INSPECT_LEGACY_AUTH_SCRIPT, 'sh', ...paths], {
        env: { ...process.env, PATH: `${noTr}:/usr/bin:/bin` },
        timeout: 10_000
      })
      expect(filesOf(running.pid).map(isThere)).toEqual([true, true, true])
      const { status } = spawnSync('/bin/sh', ['-c', INSPECT_LEGACY_AUTH_SCRIPT, 'sh', ...paths], {
        timeout: 10_000
      })
      expect(status).toBe(MARKER_PRESENT_EXIT)
      expect(filesOf(running.pid).map(isThere)).toEqual([true, true, true])
      expect(filesOf(killed).map(isThere)).toEqual([false, false, false])
      // A process that took over the id; only Linux can tell it isn't a clean-up.
      expect(filesOf(process.pid).some(isThere)).toBe(process.platform !== 'linux')
    } finally {
      running.kill()
    }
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
