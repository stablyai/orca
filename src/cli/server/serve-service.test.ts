import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import {
  isStockOrcaSystemdUnit,
  ORCA_SYSTEMD_UNIT_MARKER_PREFIX
} from '../runtime/serve/supervision/serve-service-unit'
import { installServeService, type ServeServiceDeps } from './serve-service'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setupLinuxService() {
  const root = mkdtempSync(join(tmpdir(), 'orca-serve-service-'))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const unitDir = join(homeDir, '.config', 'systemd', 'user')
  const userDataPath = getPlatformUserDataPath('linux', homeDir)
  const servicePath = '/usr/local/bin:/usr/bin'
  const command = join(root, 'bin', 'orca-ide')
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(command, '#!/bin/sh\n', { mode: 0o755 })
  const calls: string[][] = []
  const deps: ServeServiceDeps = {
    platform: 'linux',
    env: { PATH: servicePath, HOME: homeDir, ORCA_USER_DATA_PATH: userDataPath },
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

describe('installServeService systemd unit protection', () => {
  it('installs a hash-marked stock unit and allows reinstalling over stock or legacy stock units', async () => {
    const { unitPath, command, userDataPath, servicePath, deps } = setupLinuxService()
    const expected = { userDataPath, path: servicePath }

    await installServeService({ command, dryRun: false }, deps)
    const installed = readFileSync(unitPath, 'utf8')
    expect(installed.startsWith(ORCA_SYSTEMD_UNIT_MARKER_PREFIX)).toBe(true)
    expect(isStockOrcaSystemdUnit(installed, expected)).toBe(true)

    // Pre-marker stock unit (including one before TasksMax=infinity) may be replaced without --force.
    const body = installed.slice(installed.indexOf('\n') + 1)
    const legacyStock = body.replace('TasksMax=infinity\n', '')
    writeFileSync(unitPath, legacyStock)
    expect(isStockOrcaSystemdUnit(legacyStock, expected)).toBe(true)

    await installServeService({ command, port: '6769', dryRun: false }, deps)
    const updated = readFileSync(unitPath, 'utf8')
    expect(updated).toContain('--port 6769')
    expect(updated.startsWith(ORCA_SYSTEMD_UNIT_MARKER_PREFIX)).toBe(true)
  })

  it('refuses in-place edits on marked and legacy units without --force, and overwrites with --force', async () => {
    const { unitPath, command, userDataPath, servicePath, deps, calls } = setupLinuxService()
    const expected = { userDataPath, path: servicePath }
    await installServeService({ command, dryRun: false }, deps)
    const stockMarked = readFileSync(unitPath, 'utf8')
    const stockLegacy = stockMarked.slice(stockMarked.indexOf('\n') + 1)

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
      ['bare ExecStart wrapper', (u) => u.replace(`ExecStart=${command}`, 'ExecStart=orca-wrapper')]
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
})
