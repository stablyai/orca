import { describe, expect, it } from 'vitest'
import { parseArgs as parseOrcadArgs } from './orcad-command-arguments'
import { normalizeServeModeArgv } from '../../startup/serve-launch/serve-mode-argv'
import { getServeOptions } from '../../startup/serve-launch/serve-options'

describe('orcad and Electron serve browser-sidecar argument parsing', () => {
  it('parses and validates --no-browser and --browser-sidecar in orcad CLI args', () => {
    expect(parseOrcadArgs(['--no-browser']).browserSidecar).toBe('off')
    expect(parseOrcadArgs(['--browser-sidecar', 'eager']).browserSidecar).toBe('eager')
    expect(parseOrcadArgs(['--browser-sidecar', 'on-demand']).browserSidecar).toBe('on-demand')
    expect(() => parseOrcadArgs(['--no-browser', '--browser-sidecar', 'eager'])).toThrow(
      /--no-browser.*--browser-sidecar/
    )
    expect(() => parseOrcadArgs(['--browser-sidecar', 'bogus'])).toThrow(/on-demand.*eager.*off/)
    expect(() => parseOrcadArgs(['--browser-sidecar'])).toThrow(/--browser-sidecar/)
  })

  it('normalizes and validates --no-browser and --browser-sidecar in Electron serve launch', () => {
    const normalizedNoBrowser = normalizeServeModeArgv(['orca', 'serve', '--no-browser'])
    expect(normalizedNoBrowser).toContain('--serve-no-browser')
    expect(getServeOptions(normalizedNoBrowser).browserSidecar).toBe('off')

    const normalizedEager = normalizeServeModeArgv(['orca', 'serve', '--browser-sidecar', 'eager'])
    expect(normalizedEager).toEqual(['orca', '--serve', '--serve-browser-sidecar', 'eager'])
    expect(getServeOptions(normalizedEager).browserSidecar).toBe('eager')
    expect(() =>
      getServeOptions(['--serve', '--no-browser', '--browser-sidecar', 'eager'])
    ).toThrow(/--no-browser.*--browser-sidecar/)
  })
})
