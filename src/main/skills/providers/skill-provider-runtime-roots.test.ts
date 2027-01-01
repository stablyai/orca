import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { SKILL_INSTALL_PROVIDERS } from '#shared/skills/installation/skill-install-providers'
import {
  resolveEnvironmentSkillProviderRoots,
  resolveWslSkillProviderRoots
} from './skill-provider-runtime-roots'

describe('resolveEnvironmentSkillProviderRoots', () => {
  it('honors a GJC agent directory equal to the user home without relaxing other providers', () => {
    const home = resolve('/fixture')
    expect(resolveEnvironmentSkillProviderRoots({ GJC_CODING_AGENT_DIR: home }, home)).toEqual({
      'gajae-code': resolve(home, 'skills')
    })
    expect(
      resolveEnvironmentSkillProviderRoots({ CLAUDE_CONFIG_DIR: home }, home)['claude']
    ).toBeUndefined()
  })

  it('uses Windows case-insensitive equality only for the GJC home override', () => {
    expect(
      resolveEnvironmentSkillProviderRoots(
        { GJC_CODING_AGENT_DIR: 'c:\\users\\dev' },
        'C:\\Users\\Dev',
        'win32'
      )
    ).toEqual({ 'gajae-code': 'c:\\users\\dev\\skills' })
    expect(
      resolveEnvironmentSkillProviderRoots(
        { CLAUDE_CONFIG_DIR: 'c:\\users\\dev' },
        'C:\\Users\\Dev',
        'win32'
      )['claude']
    ).toBeUndefined()
    expect(
      resolveEnvironmentSkillProviderRoots(
        { GJC_CODING_AGENT_DIR: 'C:\\Users' },
        'C:\\Users\\Dev',
        'win32'
      )['gajae-code']
    ).toBeUndefined()
  })

  it('keeps an explicit GJC home equal to HOME ahead of the WSL config-dir fallback', async () => {
    const home = '/home/dev'
    const homes = SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
      provider.homeEnv ? [provider.id === 'gajae-code' ? home : ''] : []
    )
    const fields = [home, ...homes, '.gjc-alt', '']
    const roots = await resolveWslSkillProviderRoots('Ubuntu', async () => fields.join('\0'))
    expect(roots['gajae-code']).toBe(toWindowsWslPath('/home/dev/skills', 'Ubuntu'))
    expect(roots['gajae-code']).not.toContain('.gjc-alt')
  })
})
