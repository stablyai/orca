import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILT_IN_ACP_REGISTRY_AGENTS } from '../../../shared/acp/acp-registry-types'
import { resolveEnvironmentSkillProviderRoots } from '../providers/skill-provider-runtime-roots'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

const home = join('/', 'users', 'someone')
const repo = join('/', 'work', 'project')

function vibeRoots(providerRootOverrides = {}) {
  return buildSkillDiscoverySources({
    homeDir: home,
    cwd: repo,
    providerRootOverrides
  }).filter((root) => root.owner === 'mistral-vibe')
}

describe('Mistral Vibe skill folders', () => {
  it('scans the Vibe home and project folders beside the shared .agents roots', () => {
    expect(vibeRoots().map((root) => [root.sourceKind, root.path])).toEqual([
      ['home', join(home, '.vibe', 'skills')],
      ['repo', join(repo, '.vibe', 'skills')]
    ])
    const shared = buildSkillDiscoverySources({
      homeDir: home,
      cwd: repo,
      providerRootOverrides: {}
    })
      .filter((root) => root.owner === null)
      .map((root) => root.path)
    expect(shared).toEqual(
      expect.arrayContaining([join(home, '.agents', 'skills'), join(repo, '.agents', 'skills')])
    )
  })

  it('follows an absolute VIBE_HOME for the home folder', () => {
    const vibeHome = join(home, 'elsewhere', 'vibe')
    const overrides = resolveEnvironmentSkillProviderRoots({ VIBE_HOME: vibeHome }, home)
    expect(overrides['mistral-vibe']).toBe(join(vibeHome, 'skills'))
    expect(vibeRoots(overrides).find((root) => root.sourceKind === 'home')?.path).toBe(
      join(vibeHome, 'skills')
    )
  })

  it('marks the ACP registry listing as the built-in agent', () => {
    expect(BUILT_IN_ACP_REGISTRY_AGENTS['mistral-vibe']).toBe('mistral-vibe')
  })
})
