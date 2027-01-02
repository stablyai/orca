import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ORCA_BROWSER_IDLE_TIMEOUT_ENV,
  ORCA_BROWSER_SIDECAR_ENV
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { parseArgs as parseCliArgs, validateCommandAndFlags } from '../../arguments/args'
import { SERVE_COMMAND_SPECS } from '../../specs/serve'
import {
  installServeService,
  readServeServiceStatus,
  uninstallServeService,
  type ServeServiceDeps
} from '../../server/serve-service'
import { orcadServeProcessSpec } from '../serve/startup/serve-orcad-launch'
import { serveServiceArgs } from '../serve/supervision/serve-service-unit'
import { getOptionalServeBrowserSidecar } from './serve-browser-sidecar-flag'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function createDryRunServiceDeps(extraEnv: NodeJS.ProcessEnv = {}): {
  command: string
  deps: ServeServiceDeps
} {
  const root = mkdtempSync(join(tmpdir(), 'orca-serve-sidecar-service-'))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const command = join(root, 'bin', 'orca-ide')
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(command, '#!/bin/sh\n', { mode: 0o755 })
  return {
    command,
    deps: {
      platform: 'linux',
      env: {
        PATH: '/usr/local/bin:/usr/bin',
        HOME: homeDir,
        XDG_CONFIG_HOME: join(homeDir, '.config'),
        ORCA_USER_DATA_PATH: join(homeDir, '.config', 'orca'),
        ...extraEnv
      },
      homeDir,
      uid: 1000,
      run: async () => ({ code: 1, out: '' })
    }
  }
}

describe('CLI serve browser-sidecar flags, supervisor forwarding, and service unit args', () => {
  it('parses and validates --no-browser, --browser-sidecar, and ORCA_BROWSER_SIDECAR env', () => {
    const parsedCliOff = parseCliArgs(['serve', '--no-browser'], [['serve']], SERVE_COMMAND_SPECS)
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedCliOff)
    expect(getOptionalServeBrowserSidecar(parsedCliOff.flags, {})).toBe('off')

    const parsedCliEager = parseCliArgs(
      ['serve', '--browser-sidecar', 'eager'],
      [['serve']],
      SERVE_COMMAND_SPECS
    )
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedCliEager)
    expect(getOptionalServeBrowserSidecar(parsedCliEager.flags, {})).toBe('eager')

    const parsedCliConflict = parseCliArgs(
      ['serve', '--no-browser', '--browser-sidecar', 'eager'],
      [['serve']],
      SERVE_COMMAND_SPECS
    )
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedCliConflict)
    expect(() => getOptionalServeBrowserSidecar(parsedCliConflict.flags, {})).toThrow(
      /--no-browser.*--browser-sidecar/
    )

    const parsedCliMissing = parseCliArgs(
      ['serve', '--browser-sidecar'],
      [['serve']],
      SERVE_COMMAND_SPECS
    )
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedCliMissing)
    expect(() => getOptionalServeBrowserSidecar(parsedCliMissing.flags, {})).toThrow(
      /--browser-sidecar/
    )

    const parsedCliDefault = parseCliArgs(['serve'], [['serve']], SERVE_COMMAND_SPECS)
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedCliDefault)
    expect(getOptionalServeBrowserSidecar(parsedCliDefault.flags, {})).toBeNull()
    expect(() =>
      getOptionalServeBrowserSidecar(parsedCliDefault.flags, {
        [ORCA_BROWSER_SIDECAR_ENV]: 'invalid'
      })
    ).toThrow(/ORCA_BROWSER_SIDECAR/)
  })

  it('forwards browserSidecar and idle timeout env through supervisor launch and service unit args', () => {
    const spec = orcadServeProcessSpec(
      { kind: 'orcad', runtime: '/usr/bin/node', entry: '/app/orcad.js', version: '1.0.0' },
      { supervise: true, browserSidecar: 'off' },
      '/tmp/user-data',
      { [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: '45000' }
    )
    expect(spec.args).toEqual(expect.arrayContaining(['--browser-sidecar', 'off']))
    expect(spec.env?.[ORCA_BROWSER_IDLE_TIMEOUT_ENV]).toBe('45000')

    expect(serveServiceArgs({ browserSidecar: 'off' })).toEqual(
      expect.arrayContaining(['--browser-sidecar', 'off'])
    )
  })

  it('persists ORCA_BROWSER_SIDECAR into installed service units unless overridden by CLI flags', async () => {
    const parsedServiceInstall = parseCliArgs(
      ['serve', 'service', 'install'],
      [['serve', 'service', 'install']],
      SERVE_COMMAND_SPECS
    )
    validateCommandAndFlags(SERVE_COMMAND_SPECS, parsedServiceInstall)

    // Flag helper with includeEnv preserves ORCA_BROWSER_SIDECAR for service install.
    expect(
      getOptionalServeBrowserSidecar(
        parsedServiceInstall.flags,
        { [ORCA_BROWSER_SIDECAR_ENV]: 'off' },
        { includeEnv: true }
      )
    ).toBe('off')
    expect(
      getOptionalServeBrowserSidecar(
        parsedServiceInstall.flags,
        { [ORCA_BROWSER_SIDECAR_ENV]: 'eager' },
        { includeEnv: true }
      )
    ).toBe('eager')
    expect(
      getOptionalServeBrowserSidecar(parsedServiceInstall.flags, {}, { includeEnv: true })
    ).toBeNull()

    // Explicit CLI flag overrides ORCA_BROWSER_SIDECAR.
    const parsedExplicit = parseCliArgs(
      ['serve', 'service', 'install', '--browser-sidecar', 'eager'],
      [['serve', 'service', 'install']],
      SERVE_COMMAND_SPECS
    )
    expect(
      getOptionalServeBrowserSidecar(
        parsedExplicit.flags,
        { [ORCA_BROWSER_SIDECAR_ENV]: 'off' },
        { includeEnv: true }
      )
    ).toBe('eager')

    // Direct installServeService persists ORCA_BROWSER_SIDECAR from deps.env into the rendered systemd unit.
    const envOff = createDryRunServiceDeps({ [ORCA_BROWSER_SIDECAR_ENV]: 'off' })
    const renderedOff = await installServeService(
      { command: envOff.command, dryRun: true },
      envOff.deps
    )
    expect(String(renderedOff.content)).toContain('--browser-sidecar off')

    const envEager = createDryRunServiceDeps({ [ORCA_BROWSER_SIDECAR_ENV]: 'eager' })
    const renderedEager = await installServeService(
      { command: envEager.command, dryRun: true },
      envEager.deps
    )
    expect(String(renderedEager.content)).toContain('--browser-sidecar eager')

    // Explicit browserSidecar option overrides env.
    const renderedOverride = await installServeService(
      { command: envOff.command, browserSidecar: 'eager', dryRun: true },
      envOff.deps
    )
    expect(String(renderedOverride.content)).toContain('--browser-sidecar eager')

    // Unset env emits no --browser-sidecar flag.
    const envDefault = createDryRunServiceDeps()
    const renderedDefault = await installServeService(
      { command: envDefault.command, dryRun: true },
      envDefault.deps
    )
    expect(String(renderedDefault.content)).not.toContain('--browser-sidecar')

    // Invalid env fails closed on install.
    const envInvalid = createDryRunServiceDeps({ [ORCA_BROWSER_SIDECAR_ENV]: 'invalid' })
    await expect(
      installServeService({ command: envInvalid.command, dryRun: true }, envInvalid.deps)
    ).rejects.toThrow(/ORCA_BROWSER_SIDECAR/)

    // Invalid ORCA_BROWSER_SIDECAR must NOT block service status or uninstall (only install validates it).
    await expect(readServeServiceStatus(envInvalid.deps)).resolves.toMatchObject({
      installed: false,
      manager: 'systemd',
      name: 'orca-serve.service'
    })
    await expect(uninstallServeService(envInvalid.deps)).resolves.toMatchObject({
      removed: false,
      manager: 'systemd',
      name: 'orca-serve.service'
    })
  })
})
