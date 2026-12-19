import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('CodeBuddy AI Vault session roots', () => {
  it('honors an absolute CODEBUDDY_CONFIG_DIR for projects', () => {
    const customConfigDir = join(tmpdir(), 'custom-codebuddy-config')
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', customConfigDir)
    expect(AI_VAULT_AGENT_SOURCES.codebuddy.rootDirs({}, [])).toEqual([
      join(customConfigDir, 'projects')
    ])
  })
})
