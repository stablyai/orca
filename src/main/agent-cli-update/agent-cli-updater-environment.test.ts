import { describe, expect, it } from 'vitest'
import { agentCliUpdateCommand, agentCliUpdaterEnvironment } from './agent-cli-updater-environment'

describe('agentCliUpdaterEnvironment', () => {
  it('puts System32 ahead of Git for Windows tools on Windows, once', () => {
    const env = {
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Program Files\\Git\\usr\\bin;"C:\\WINDOWS\\system32\\";C:\\tools'
    }
    expect(agentCliUpdaterEnvironment('codex', env, 'win32').Path).toBe(
      'C:\\Windows\\System32;C:\\Program Files\\Git\\usr\\bin;C:\\tools'
    )
  })

  it('keeps the PATH key casing and the order of the other entries', () => {
    const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\b;C:\\a;C:\\Program Files\\Git\\usr\\bin' }
    const result = agentCliUpdaterEnvironment('codex', env, 'win32')
    expect(Object.keys(result)).toEqual(['SystemRoot', 'PATH'])
    expect(result.PATH).toBe('C:\\Windows\\System32;C:\\b;C:\\a;C:\\Program Files\\Git\\usr\\bin')
  })

  it("leaves other agents' updater PATH alone so Git's bash stays ahead of System32's", () => {
    const env = {
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Program Files\\Git\\bin;C:\\Windows\\System32'
    }
    expect(agentCliUpdaterEnvironment('opencode', env, 'win32')).toBe(env)
  })

  it('leaves other platforms alone', () => {
    const env = { PATH: '/usr/bin:/bin' }
    expect(agentCliUpdaterEnvironment('codex', env, 'linux')).toBe(env)
  })
})

describe("the command shown for a CLI behind the user's own link", () => {
  const cli = { command: 'omp', packageManagerLink: '/opt/a "$b"/bin/omp' }
  it.each([
    [{ runnable: true, args: ['update'] }, 'PATH="/opt/a \\"\\$b\\"/bin:$PATH" omp update'],
    [
      { runnable: false, command: 'npm install -g omp@latest' },
      'PATH="/opt/a \\"\\$b\\"/bin:$PATH" npm install -g omp@latest'
    ],
    [{ runnable: false, command: 'https://example.com' }, 'https://example.com']
  ] as const)('%j', (plan, command) => {
    expect(agentCliUpdateCommand(cli, plan)).toBe(command)
  })

  it('quotes a link name the shell would split', () => {
    const named = { command: 'omp', packageManagerLink: '/opt/bin/omp; x' }
    expect(agentCliUpdateCommand(named, { runnable: true, args: ['update'] })).toBe(
      `PATH="/opt/bin:$PATH" 'omp; x' update`
    )
  })
})
