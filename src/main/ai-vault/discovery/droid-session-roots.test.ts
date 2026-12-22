import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Droid AI Vault session roots', () => {
  it('defaults to ~/.factory/{sessions,projects} when FACTORY_HOME_OVERRIDE is unset', () => {
    vi.stubEnv('FACTORY_HOME_OVERRIDE', '')
    const home = homedir()
    expect(AI_VAULT_AGENT_SOURCES.droid.rootDirs({}, [])).toEqual([
      join(home, '.factory', 'sessions'),
      join(home, '.factory', 'projects')
    ])
  })

  it('honors an absolute FACTORY_HOME_OVERRIDE for sessions and projects', () => {
    const customHome = join(tmpdir(), 'custom-droid-home')
    vi.stubEnv('FACTORY_HOME_OVERRIDE', `  ${customHome}  `)
    expect(AI_VAULT_AGENT_SOURCES.droid.rootDirs({}, [])).toEqual([
      join(customHome, '.factory', 'sessions'),
      join(customHome, '.factory', 'projects')
    ])
  })
})
