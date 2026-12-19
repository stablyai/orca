import { homedir, tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveEnvironmentSkillProviderRoots } from '../providers/skill-provider-runtime-roots'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

describe('Cursor skill discovery and installation roots', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('honors an absolute CURSOR_CONFIG_DIR for Cursor provider roots and discovery', () => {
    const customConfigDir = join(tmpdir(), 'relocated-cursor-config')
    vi.stubEnv('CURSOR_CONFIG_DIR', customConfigDir)

    expect(resolveEnvironmentSkillProviderRoots().cursor).toBe(join(customConfigDir, 'skills'))

    const cursorRoot = buildSkillDiscoverySources({ includeCwd: false }).find(
      (source) => source.id === 'home-cursor'
    )
    expect(cursorRoot?.path).toBe(join(customConfigDir, 'skills'))

    // Foreign path adapters (e.g. WSL) must not inherit the host CURSOR_CONFIG_DIR.
    const foreignCursorRoot = buildSkillDiscoverySources({
      homeDir: '/home/u',
      includeCwd: false,
      pathApi: posix
    }).find((source) => source.id === 'home-cursor')
    expect(foreignCursorRoot?.path).toBe('/home/u/.cursor/skills')
  })

  it('ignores relative CURSOR_CONFIG_DIR and falls back to ~/.cursor/skills', () => {
    vi.stubEnv('CURSOR_CONFIG_DIR', 'relative-cursor-config')

    expect(resolveEnvironmentSkillProviderRoots().cursor).toBeUndefined()

    const cursorRoot = buildSkillDiscoverySources({ includeCwd: false }).find(
      (source) => source.id === 'home-cursor'
    )
    expect(cursorRoot?.path).toBe(join(homedir(), '.cursor', 'skills'))
  })
})
