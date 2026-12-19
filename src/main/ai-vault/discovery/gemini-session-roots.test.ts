import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Gemini AI Vault session roots', () => {
  it('honors an absolute GEMINI_CLI_HOME for sessions', () => {
    const customHome = join(tmpdir(), 'custom-gemini-home')
    vi.stubEnv('GEMINI_CLI_HOME', customHome)
    expect(AI_VAULT_AGENT_SOURCES.gemini.rootDirs({}, [])).toEqual([
      join(customHome, '.gemini', 'tmp')
    ])
  })

  it('falls back to homedir when GEMINI_CLI_HOME is relative', () => {
    vi.stubEnv('GEMINI_CLI_HOME', 'relative-gemini-home')
    expect(AI_VAULT_AGENT_SOURCES.gemini.rootDirs({}, [])).toEqual([
      join(homedir(), '.gemini', 'tmp')
    ])
  })
})
