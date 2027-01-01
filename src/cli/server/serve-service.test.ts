import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import {
  isStockOrcaSystemdUnit,
  ORCA_SYSTEMD_UNIT_MARKER_PREFIX
} from '../runtime/serve/supervision/serve-service-unit'
import {
  readExistingSystemdUnit,
  writeSystemdUnitSafely
} from '../runtime/serve/supervision/serve-systemd-unit-file'
import { installServeService, type ServeServiceDeps } from './serve-service'

const tempDirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setupLinuxService() {
  const root = mkdtempSync(join(tmpdir(), 'orca-serve-service-'))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const configHome = join(homeDir, '.config')
  vi.stubEnv('HOME', homeDir)
  vi.stubEnv('USERPROFILE', homeDir)
  vi.stubEnv('XDG_CONFIG_HOME', configHome)
  const unitDir = join(configHome, 'systemd', 'user')
  const userDataPath = getPlatformUserDataPath('linux', homeDir)
  vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
  const servicePath = '/usr/local/bin:/usr/bin'
  const command = join(root, 'bin', 'orca-ide')
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(command, '#!/bin/sh\n', { mode: 0o755 })
  const calls: string[][] = []
  const deps: ServeServiceDeps = {
    platform: 'linux',
    env: {
      PATH: servicePath,
      HOME: homeDir,
      XDG_CONFIG_HOME: configHome,
      ORCA_USER_DATA_PATH: userDataPath
    },
    homeDir,
    uid: 1000,
    run: async (program, args) => {
      calls.push([program, ...args])
      if (program === 'busctl') {
        return { code: 1, out: '' }
      }
      if (program === 'loginctl') {
        return { code: 0, out: 'yes\n' }
      }
      return { code: 0, out: '' }
    }
  }
  return {
    root,
    unitPath: join(unitDir, 'orca-serve.service'),
    unitDir,
    command,
    userDataPath,
    servicePath,
    deps,
    calls
  }
}

function legacyUnit(marked: string): string {
  return marked.slice(marked.indexOf('\n') + 1).replace('OOMPolicy=continue\n', '')
}

describe('installServeService systemd unit protection', () => {
  it('installs a hash-marked stock unit and allows reinstalling over stock or legacy stock units', async () => {
    const { unitPath, command, userDataPath, servicePath, deps } = setupLinuxService()
    const expected = { userDataPath, path: servicePath }

    await installServeService({ command, dryRun: false }, deps)
    const installed = readFileSync(unitPath, 'utf8')
    expect(installed.startsWith(ORCA_SYSTEMD_UNIT_MARKER_PREFIX)).toBe(true)
    expect(isStockOrcaSystemdUnit(installed, expected)).toBe(true)

    // Pre-marker stock unit (including one before TasksMax=infinity) may be replaced without --force.
    const legacyStock = legacyUnit(installed).replace('TasksMax=infinity\n', '')
    writeFileSync(unitPath, legacyStock)
    expect(isStockOrcaSystemdUnit(legacyStock, expected)).toBe(true)

    await installServeService({ command, port: '6769', bind: 'localhost', dryRun: false }, deps)
    const updated = readFileSync(unitPath, 'utf8')
    expect(updated).toContain('--port 6769 --bind 127.0.0.1')
    expect(updated.startsWith(ORCA_SYSTEMD_UNIT_MARKER_PREFIX)).toBe(true)

    const canonicalLegacyWithBindAndPort = legacyUnit(updated)
    expect(isStockOrcaSystemdUnit(canonicalLegacyWithBindAndPort, expected)).toBe(true)
  })

  it('refuses in-place edits on marked and legacy units without --force, and overwrites with --force', async () => {
    const { unitPath, command, userDataPath, servicePath, deps, calls } = setupLinuxService()
    const expected = { userDataPath, path: servicePath }
    await installServeService({ command, dryRun: false }, deps)
    const stockMarked = readFileSync(unitPath, 'utf8')
    const stockLegacy = legacyUnit(stockMarked)

    const edits: [string, (unit: string) => string][] = [
      [
        'extra Environment line',
        (u) =>
          u.replace(
            'Restart=on-failure\n',
            'Environment=ORCA_TERMINAL_MEMORY_MAX=16G\nRestart=on-failure\n'
          )
      ],
      ['ExecStart=- prefix', (u) => u.replace(`ExecStart=${command}`, `ExecStart=-${command}`)],
      [
        'modified ORCA_USER_DATA_PATH',
        (u) =>
          u.replace(`ORCA_USER_DATA_PATH=${userDataPath}`, 'ORCA_USER_DATA_PATH=/srv/orca-profile')
      ],
      [
        'prepended PATH',
        (u) => u.replace(`PATH=${servicePath}`, `PATH=/custom/bin:${servicePath}`)
      ],
      [
        'bare ExecStart wrapper',
        (u) => u.replace(`ExecStart=${command}`, 'ExecStart=orca-wrapper')
      ],
      [
        'non-canonical --bind localhost',
        (u) =>
          u.replace(
            'serve --supervise --no-pairing\n',
            'serve --supervise --no-pairing --bind localhost\n'
          )
      ],
      [
        'invalid --bind example.com',
        (u) =>
          u.replace(
            'serve --supervise --no-pairing\n',
            'serve --supervise --no-pairing --bind example.com\n'
          )
      ],
      [
        'out-of-range --port 70000',
        (u) =>
          u.replace(
            'serve --supervise --no-pairing\n',
            'serve --supervise --no-pairing --port 70000\n'
          )
      ]
    ]

    for (const [label, mutate] of edits) {
      for (const base of [stockMarked, stockLegacy]) {
        calls.length = 0
        const edited = mutate(base)
        expect(isStockOrcaSystemdUnit(edited, expected), label).toBe(false)
        writeFileSync(unitPath, edited)

        let err: unknown
        try {
          await installServeService({ command, dryRun: false }, deps)
        } catch (error) {
          err = error
        }
        expect(err, label).toBeInstanceOf(RuntimeClientError)
        if (!(err instanceof RuntimeClientError)) {
          throw new Error(`Expected RuntimeClientError for ${label}`)
        }
        expect(err.code, label).toBe('service_unit_customized')
        expect(err.message, label).toMatch(/override\.conf.*--force/s)
        expect(readFileSync(unitPath, 'utf8'), label).toBe(edited)
        expect(
          calls.some((call) => call.includes('restart')),
          label
        ).toBe(false)
      }
    }

    const unmanaged = '[Unit]\nDescription=Custom Orca\n[Service]\nExecStart=/opt/orca-ide serve\n'
    writeFileSync(unitPath, unmanaged)
    await expect(installServeService({ command, dryRun: false }, deps)).rejects.toMatchObject({
      code: 'service_unit_customized'
    })
    expect(readFileSync(unitPath, 'utf8')).toBe(unmanaged)

    await installServeService({ command, force: true, dryRun: false }, deps)
    expect(readFileSync(unitPath, 'utf8')).toContain(ORCA_SYSTEMD_UNIT_MARKER_PREFIX)
    expect(calls.some((call) => call.includes('restart'))).toBe(true)
  })

  it('refuses symlinked units without --force and never overwrites or creates symlink targets even with --force', async () => {
    const { root, unitPath, unitDir, command, deps, calls } = setupLinuxService()
    await installServeService({ command, dryRun: false }, deps)
    const stockContent = readFileSync(unitPath, 'utf8')
    unlinkSync(unitPath)

    // Symlink pointing to an external copy of a stock unit in dotfiles.
    const dotfilesTarget = join(root, 'dotfiles-orca-serve.service')
    writeFileSync(dotfilesTarget, stockContent)
    mkdirSync(unitDir, { recursive: true })
    symlinkSync(dotfilesTarget, unitPath)
    calls.length = 0

    await expect(installServeService({ command, dryRun: false }, deps)).rejects.toMatchObject({
      code: 'service_unit_customized'
    })
    expect(lstatSync(unitPath).isSymbolicLink()).toBe(true)
    expect(readFileSync(dotfilesTarget, 'utf8')).toBe(stockContent)
    expect(calls.some((call) => call.includes('restart'))).toBe(false)

    // With --force, only the unit entry itself is atomically replaced; the symlink target stays intact.
    await installServeService({ command, port: '7001', force: true, dryRun: false }, deps)
    expect(lstatSync(unitPath).isSymbolicLink()).toBe(false)
    expect(lstatSync(unitPath).isFile()).toBe(true)
    expect(readFileSync(unitPath, 'utf8')).toContain('--port 7001')
    expect(readFileSync(dotfilesTarget, 'utf8')).toBe(stockContent)

    // Dangling symlink must neither be followed nor have its target created.
    unlinkSync(unitPath)
    const danglingTarget = join(root, 'dangling-target.service')
    symlinkSync(danglingTarget, unitPath)
    await expect(installServeService({ command, dryRun: false }, deps)).rejects.toMatchObject({
      code: 'service_unit_customized'
    })
    expect(existsSync(danglingTarget)).toBe(false)

    await installServeService({ command, force: true, dryRun: false }, deps)
    expect(existsSync(danglingTarget)).toBe(false)
    expect(lstatSync(unitPath).isFile()).toBe(true)

    // Hard-linked regular unit is atomically replaced without truncating its sibling link, and mode is preserved.
    chmodSync(unitPath, 0o640)
    const beforeContent = readFileSync(unitPath, 'utf8')
    const hardLink = join(root, 'sibling-hardlink.service')
    linkSync(unitPath, hardLink)
    await installServeService({ command, port: '7002', dryRun: false }, deps)
    expect(readFileSync(hardLink, 'utf8')).toBe(beforeContent)
    expect(readFileSync(unitPath, 'utf8')).toContain('--port 7002')
    expect(lstatSync(unitPath).mode & 0o777).toBe(0o640)
  })

  it('refuses replacing a regular unit when its mode changes between snapshot and commit', async () => {
    const { unitPath, unitDir, command, deps } = setupLinuxService()
    await installServeService({ command, dryRun: false }, deps)
    chmodSync(unitPath, 0o644)
    const originalContent = readFileSync(unitPath, 'utf8')
    const snapshot = readExistingSystemdUnit(unitPath)
    expect(snapshot.kind).toBe('regular')

    chmodSync(unitPath, 0o600)

    let err: unknown
    try {
      writeSystemdUnitSafely(unitPath, `${originalContent}# updated\n`, snapshot, false)
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(RuntimeClientError)
    if (!(err instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError on concurrent chmod')
    }
    expect(err.code).toBe('service_unit_customized')
    expect(lstatSync(unitPath).mode & 0o777).toBe(0o600)
    expect(readFileSync(unitPath, 'utf8')).toBe(originalContent)
    expect(readdirSync(unitDir)).toEqual(['orca-serve.service'])
  })
})
