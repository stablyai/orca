import { afterEach, describe, expect, it, vi } from 'vitest'

const { resolveCliCommandAsync } = vi.hoisted(() => ({ resolveCliCommandAsync: vi.fn() }))

vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))

import { agentCliUpdaterEnvironment, resolveUpdaterProgram } from './agent-cli-updater-environment'

afterEach(() => {
  vi.useRealTimers()
  resolveCliCommandAsync.mockReset()
})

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

describe('resolveUpdaterProgram', () => {
  it('rejects if PATH resolution hangs past its deadline', async () => {
    vi.useFakeTimers()
    resolveCliCommandAsync.mockReturnValue(new Promise(() => {}))
    const pending = resolveUpdaterProgram('uv', { PATH: '/usr/bin' }, 500)
    const caught = expect(pending).rejects.toThrow('Timed out locating uv on PATH')
    await vi.advanceTimersByTimeAsync(500)
    await caught
  })
})
