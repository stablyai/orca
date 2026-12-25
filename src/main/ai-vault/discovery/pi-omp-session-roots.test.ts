import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeAgentSessionsDir } from './agent-session-directories'
import { AI_VAULT_AGENT_SOURCES } from './session-scanner-agent-sources'
import { resolveOmpSessionsDir } from '../scanners/omp/omp-session-root'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Pi and OMP AI Vault session roots', () => {
  it('expands a leading tilde in PI_CODING_AGENT_DIR for Pi session discovery', () => {
    vi.stubEnv('PI_CODING_AGENT_DIR', '~/custom-pi/agent')
    expect(AI_VAULT_AGENT_SOURCES.pi.rootDirs({}, [])).toEqual([
      join(homedir(), 'custom-pi', 'agent', 'sessions')
    ])
  })

  it('expands leading tilde paths in normalizeAgentSessionsDir', () => {
    const home = join(tmpdir(), 'pi-tilde-home')
    expect(normalizeAgentSessionsDir('~/.pi', '.pi', home)).toBe(
      join(home, '.pi', 'agent', 'sessions')
    )
    expect(normalizeAgentSessionsDir('~/my-omp/agent/', '.omp', home)).toBe(
      join(home, 'my-omp', 'agent', 'sessions')
    )
    expect(normalizeAgentSessionsDir('~/my-pi-sessions/sessions', '.pi', home)).toBe(
      join(home, 'my-pi-sessions', 'sessions')
    )
  })

  it('expands a leading tilde in PI_CODING_AGENT_DIR and OMP_CODING_AGENT_DIR for OMP', () => {
    const home = join(tmpdir(), 'omp-tilde-home')
    expect(
      resolveOmpSessionsDir({
        homeDir: home,
        env: { PI_CODING_AGENT_DIR: '~/custom-omp/agent' }
      })
    ).toBe(join(resolve(home, 'custom-omp', 'agent'), 'sessions'))
    expect(
      resolveOmpSessionsDir({
        homeDir: home,
        env: { OMP_CODING_AGENT_DIR: '~/legacy-omp/agent' }
      })
    ).toBe(join(home, 'legacy-omp', 'agent', 'sessions'))
  })

  it('ignores a tilde-prefixed inherited PI_CODING_AGENT_DIR on OMP_PROFILE override', () => {
    const home = join(tmpdir(), 'omp-override-home')
    expect(
      resolveOmpSessionsDir({
        homeDir: home,
        env: {
          OMP_PROFILE: 'default',
          PI_PROFILE: 'work',
          PI_CODING_AGENT_DIR: '~/.omp/profiles/work/agent'
        }
      })
    ).toBe(join(home, '.omp', 'agent', 'sessions'))
  })

  it('ignores whitespace-only PI_CODING_AGENT_DIR in resolveOmpSessionsDir', () => {
    const home = join(tmpdir(), 'omp-blank-home')
    expect(
      resolveOmpSessionsDir({
        homeDir: home,
        env: { PI_CODING_AGENT_DIR: '   ' }
      })
    ).toBe(join(home, '.omp', 'agent', 'sessions'))
  })
})
