import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'
import { resolveOmpSessionsDir } from '../scanners/omp/omp-session-root'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Pi and OMP session roots with a leading tilde', () => {
  it.each([
    ['~/custom-pi/agent', join(homedir(), 'custom-pi', 'agent', 'sessions')],
    ['~', join(homedir(), 'sessions')]
  ])('resolves PI_CODING_AGENT_DIR=%s to where Pi writes', (value, expected) => {
    vi.stubEnv('PI_CODING_AGENT_DIR', value)
    expect(AI_VAULT_AGENT_SOURCES.pi.rootDirs({}, [])).toEqual([expected])
  })

  it('expands OMP_CODING_AGENT_DIR against the given home', () => {
    const home = join(tmpdir(), 'omp-tilde-home')
    expect(
      resolveOmpSessionsDir({ homeDir: home, env: { OMP_CODING_AGENT_DIR: '~/legacy-omp/agent' } })
    ).toBe(join(home, 'legacy-omp', 'agent', 'sessions'))
  })
})
