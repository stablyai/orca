import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import {
  isStockOrcaSystemdUnit,
  ORCA_SYSTEMD_UNIT_MARKER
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
  const command = join(root, 'bin', 'orca-ide')
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(command, '#!/bin/sh\n', { mode: 0o755 })
  const calls: string[][] = []
  const deps: ServeServiceDeps = {
    platform: 'linux',
    env: { PATH: '/usr/local/bin:/usr/bin', HOME: homeDir, ORCA_USER_DATA_PATH: userDataPath },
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
  return { unitPath: join(unitDir, 'orca-serve.service'), unitDir, command, deps, calls }
}

describe('installServeService systemd unit protection', () => {
  it('installs a marked stock unit and allows reinstalling over stock or legacy stock units', async () => {
    const { unitPath, command, deps } = setupLinuxService()

    await installServeService({ command, dryRun: false }, deps)
    const installed = readFileSync(unitPath, 'utf8')
    expect(installed.startsWith(`${ORCA_SYSTEMD_UNIT_MARKER}\n`)).toBe(true)
    expect(isStockOrcaSystemdUnit(installed)).toBe(true)

    // Pre-marker stock unit (including one before TasksMax=infinity) may be replaced without --force.
    const legacyStock = installed
      .replace(`${ORCA_SYSTEMD_UNIT_MARKER}\n`, '')
      .replace('TasksMax=infinity\n', '')
    writeFileSync(unitPath, legacyStock)
    expect(isStockOrcaSystemdUnit(legacyStock)).toBe(true)

    await installServeService({ command, port: '6769', dryRun: false }, deps)
    const updated = readFileSync(unitPath, 'utf8')
    expect(updated).toContain('--port 6769')
    expect(updated.startsWith(`${ORCA_SYSTEMD_UNIT_MARKER}\n`)).toBe(true)
  })

  it('refuses to overwrite a customized or unmanaged unit without --force, and overwrites with --force', async () => {
    const { unitPath, command, deps, calls } = setupLinuxService()
    await installServeService({ command, dryRun: false }, deps)
    calls.length = 0

    const customized = readFileSync(unitPath, 'utf8').replace(
      'Restart=on-failure\n',
      'Environment=ORCA_TERMINAL_MEMORY_MAX=16G\nRestart=on-failure\n'
    )
    writeFileSync(unitPath, customized)
    expect(isStockOrcaSystemdUnit(customized)).toBe(false)

    let customizedErr: unknown
    try {
      await installServeService({ command, dryRun: false }, deps)
    } catch (error) {
      customizedErr = error
    }
    expect(customizedErr).toBeInstanceOf(RuntimeClientError)
    if (!(customizedErr instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    expect(customizedErr.code).toBe('service_unit_customized')
    expect(customizedErr.message).toMatch(/override\.conf.*--force/s)
    expect(readFileSync(unitPath, 'utf8')).toBe(customized)
    expect(calls.some((call) => call.includes('restart'))).toBe(false)

    const unmanaged = '[Unit]\nDescription=Custom Orca\n[Service]\nExecStart=/opt/orca-ide serve\n'
    writeFileSync(unitPath, unmanaged)
    await expect(installServeService({ command, dryRun: false }, deps)).rejects.toMatchObject({
      code: 'service_unit_customized'
    })
    expect(readFileSync(unitPath, 'utf8')).toBe(unmanaged)

    await installServeService({ command, force: true, dryRun: false }, deps)
    expect(readFileSync(unitPath, 'utf8')).toContain(ORCA_SYSTEMD_UNIT_MARKER)
    expect(calls.some((call) => call.includes('restart'))).toBe(true)
  })
})
