import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

describe('Home skill folder environment overrides', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['home-copilot', 'COPILOT_HOME', ['skills'], '.copilot/skills'],
    ['home-droid', 'FACTORY_HOME_OVERRIDE', ['.factory', 'skills'], '.factory/skills'],
    ['home-pi', 'PI_CODING_AGENT_DIR', ['skills'], '.pi/agent/skills'],
    ['home-prime-agent', 'PRIME_AGENT_CODING_AGENT_DIR', ['skills'], '.prime/agent/skills']
  ] as const)(
    'honors %s override %s on this host but not for a custom path adapter',
    (sourceId, envVar, subSegments, defaultPosix) => {
      const relocated = join(tmpdir(), `relocated-${sourceId}`)
      vi.stubEnv(envVar, relocated)

      const rootPath = (args: Parameters<typeof buildSkillDiscoverySources>[0]) =>
        buildSkillDiscoverySources(args).find((source) => source.id === sourceId)?.path

      expect(rootPath({ includeCwd: false })).toBe(join(relocated, ...subSegments))
      expect(rootPath({ homeDir: '/home/u', includeCwd: false, pathApi: posix })).toBe(
        `/home/u/${defaultPosix}`
      )
    }
  )

  it('falls back to the default home folder when an env override is relative', () => {
    const homeDir = join(tmpdir(), 'home-fallback-test')
    vi.stubEnv('COPILOT_HOME', 'relative/copilot')
    vi.stubEnv('FACTORY_HOME_OVERRIDE', 'relative/factory')
    vi.stubEnv('PI_CODING_AGENT_DIR', 'relative/pi')
    vi.stubEnv('PRIME_AGENT_CODING_AGENT_DIR', 'relative/prime')

    const sources = buildSkillDiscoverySources({ homeDir, includeCwd: false })
    const pathOf = (id: string) => sources.find((source) => source.id === id)?.path

    expect(pathOf('home-copilot')).toBe(join(homeDir, '.copilot', 'skills'))
    expect(pathOf('home-droid')).toBe(join(homeDir, '.factory', 'skills'))
    expect(pathOf('home-pi')).toBe(join(homeDir, '.pi', 'agent', 'skills'))
    expect(pathOf('home-prime-agent')).toBe(join(homeDir, '.prime', 'agent', 'skills'))
  })

  it('expands a leading ~ only for the agents that expand it themselves', () => {
    const homeDir = join(tmpdir(), 'home-tilde-test')
    vi.stubEnv('COPILOT_HOME', '~/moved')
    vi.stubEnv('FACTORY_HOME_OVERRIDE', '~/moved')
    vi.stubEnv('PI_CODING_AGENT_DIR', '~/moved-pi')
    vi.stubEnv('PRIME_AGENT_CODING_AGENT_DIR', '~/moved-prime')

    const sources = buildSkillDiscoverySources({ homeDir, includeCwd: false })
    const pathOf = (id: string) => sources.find((source) => source.id === id)?.path

    expect(pathOf('home-copilot')).toBe(join(homeDir, '.copilot', 'skills'))
    expect(pathOf('home-droid')).toBe(join(homeDir, '.factory', 'skills'))
    expect(pathOf('home-pi')).toBe(join(homeDir, 'moved-pi', 'skills'))
    expect(pathOf('home-prime-agent')).toBe(join(homeDir, 'moved-prime', 'skills'))
  })
})
