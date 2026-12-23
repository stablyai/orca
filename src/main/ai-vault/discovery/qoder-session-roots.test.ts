import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Qoder AI Vault session roots', () => {
  it('honors an absolute QODER_CONFIG_DIR for projects', () => {
    const customConfigDir = join(tmpdir(), 'custom-qoder-config')
    vi.stubEnv('QODER_CONFIG_DIR', customConfigDir)
    expect(AI_VAULT_AGENT_SOURCES.qoder?.rootDirs({}, [])).toEqual([
      join(customConfigDir, 'projects')
    ])
  })
})
