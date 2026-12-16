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

describe('the command shown for an npm or bun install', () => {
  const npmInstall = { runnable: false, command: 'npm install -g omp@latest' } as const
  const shown = (over: object, plan: Parameters<typeof agentCliUpdateCommand>[1]) =>
    agentCliUpdateCommand(
      {
        command: 'omp',
        packageManager: {
          kind: 'npm',
          link: '/opt/bin/omp',
          commandOnPath: true,
          managerOnPath: true,
          ...over
        }
      },
      plan
    )

  it('is the plain one where PATH leads to the owning npm', () => {
    expect(shown({}, npmInstall)).toBe('npm install -g omp@latest')
    expect(shown({ commandOnPath: false }, npmInstall)).toBe('npm install -g omp@latest')
  })

  it("leads with the owning folder for an updater behind the user's own link", () => {
    expect(shown({ commandOnPath: false }, { runnable: true, args: ['update'] })).toBe(
      'PATH=/opt/bin:"$PATH" omp update'
    )
  })

  it("is bun's for a bun install", () => {
    expect(shown({ kind: 'bun' }, npmInstall)).toBe('bun add -g omp@latest')
  })

  it('leads with the owning folder, quoted, where PATH leads elsewhere', () => {
    const elsewhere = { link: '/opt/a "$b"!/bin/omp; x', managerOnPath: false }
    const folder = `PATH='/opt/a "$b"!/bin':"$PATH"`
    expect(shown(elsewhere, npmInstall)).toBe(`${folder} npm install -g omp@latest`)
    expect(shown(elsewhere, { runnable: true, args: ['update'] })).toBe(`${folder} 'omp; x' update`)
    expect(shown(elsewhere, { runnable: false, command: 'https://example.com' })).toBe(
      'https://example.com'
    )
  })
})
