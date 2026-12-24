import { describe, expect, it } from 'vitest'
import { miseEnvKey } from './agent-cli-mise-cache'
import { isMiseShim } from './agent-cli-mise-tool'

describe('mise env lookup on Windows is case-insensitive', () => {
  it('detects shims via mise.exe and case-varied mise_shims_dir / mise_data_dir', () => {
    expect(isMiseShim('/custom/bin/codex.cmd', '/win/bin/mise.exe', {}, 'win32')).toBe(true)
    const shims = '/custom/shims/codex.cmd'
    expect(isMiseShim(shims, shims, { mise_shims_dir: '/custom/shims' }, 'win32')).toBe(true)
    const data = '/custom/data/shims/codex.cmd'
    expect(isMiseShim(data, data, { mise_data_dir: '/custom/data' }, 'win32')).toBe(true)
  })

  it('keys envs apart by case-varied mise_* values without merging aliases', () => {
    expect(miseEnvKey({ mise_config_dir: '/a' }, 'win32')).not.toBe(
      miseEnvKey({ mise_config_dir: '/b' }, 'win32')
    )
    expect(miseEnvKey({ MISE_CONFIG_DIR: '/a', mise_config_dir: '/b' }, 'win32')).not.toBe(
      miseEnvKey({ mise_config_dir: '/a', MISE_CONFIG_DIR: '/b' }, 'win32')
    )
  })
})
