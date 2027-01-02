import { describe, expect, it } from 'vitest'
import {
  ORCA_BROWSER_IDLE_TIMEOUT_ENV,
  ORCA_BROWSER_SIDECAR_ENV
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { parseArgs as parseCliArgs, validateCommandAndFlags } from '../../arguments/args'
import { SERVE_COMMAND_SPECS } from '../../specs/serve'
import { orcadServeProcessSpec } from '../serve/startup/serve-orcad-launch'
import { serveServiceArgs } from '../serve/supervision/serve-service-unit'
import { getOptionalServeBrowserSidecar } from './serve-browser-sidecar-flag'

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
})
