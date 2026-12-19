import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { spawnProcess, resolveClaudeCommand } = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  resolveClaudeCommand: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommand }))
vi.mock('../../providers/shell-launch/windows/windows-interactive-login-spawn', () => ({
  buildWindowsHostInteractiveLoginSpawn: () => ({
    command: 'cmd.exe',
    args: [],
    stdio: 'ignore',
    windowsHide: true,
    cleanup: async () => {},
    getTerminationPid: () => null,
    waitForTerminationPid: async () => null,
    readExitCode: async () => 1
  })
}))

import { runClaudeCommandProcess } from './claude-command-process'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

function runWindowsLogin(resolvedCommand: string): Promise<string> {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  resolveClaudeCommand.mockReturnValue(resolvedCommand)
  const child = new EventEmitter()
  spawnProcess.mockReturnValue(child)
  const login = runClaudeCommandProcess(
    ['auth', 'login'],
    { windowsPath: 'C:\\config', linuxPath: null, wslDistro: null },
    60_000
  )
  child.emit('exit', 0)
  return login
}

describe('runClaudeCommandProcess Windows interactive login', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
  })

  it('reports a missing CLI when no install was resolved', async () => {
    await expect(runWindowsLogin('claude')).rejects.toThrow('Claude Code CLI not found.')
  })

  it('reports the exit code when a resolved install fails', async () => {
    await expect(runWindowsLogin('C:\\Tools\\claude.exe')).rejects.toThrow(
      'Claude command exited with code 1.'
    )
  })

  it('unsets CLAUDE_CONFIG_DIR and routing vars for System default and preserves an explicit override', async () => {
    const savedEnv = {
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      ORCA_CLAUDE_INJECTED_CONFIG_DIR: process.env.ORCA_CLAUDE_INJECTED_CONFIG_DIR,
      ORCA_CLAUDE_PROFILE_POINTER: process.env.ORCA_CLAUDE_PROFILE_POINTER,
      ORCA_CLAUDE_USER_CONFIG_DIR: process.env.ORCA_CLAUDE_USER_CONFIG_DIR
    }
    process.env.CLAUDE_CONFIG_DIR = '/managed/profile'
    process.env.ORCA_CLAUDE_INJECTED_CONFIG_DIR = '/managed/profile'
    process.env.ORCA_CLAUDE_PROFILE_POINTER = '/tmp/pointer'
    process.env.ORCA_CLAUDE_USER_CONFIG_DIR = '~/user-claude'
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
      resolveClaudeCommand.mockReturnValue('/usr/local/bin/claude')
      spawnProcess.mockReset()
      const spawnOnce = (envConfigDir: string | null) => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          stdin: { destroy: vi.fn() },
          kill: vi.fn()
        })
        spawnProcess.mockReturnValueOnce(child)
        const promise = runClaudeCommandProcess(
          ['auth', 'login', '--claudeai'],
          { windowsPath: '/Users/dev/.claude', linuxPath: null, wslDistro: null, envConfigDir },
          60_000
        )
        child.emit('close', 0)
        return promise
      }

      await spawnOnce(null)
      const defaultEnv: NodeJS.ProcessEnv = spawnProcess.mock.calls[0][0].env
      expect(defaultEnv.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect(defaultEnv.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
      expect(defaultEnv.ORCA_CLAUDE_PROFILE_POINTER).toBeUndefined()
      expect(defaultEnv.ORCA_CLAUDE_USER_CONFIG_DIR).toBeUndefined()

      await spawnOnce('~/user-claude')
      const customEnv: NodeJS.ProcessEnv = spawnProcess.mock.calls[1][0].env
      expect(customEnv.CLAUDE_CONFIG_DIR).toBe('~/user-claude')
      expect(customEnv.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
      expect(customEnv.ORCA_CLAUDE_PROFILE_POINTER).toBeUndefined()
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }
  })

  it('unsets CLAUDE_CONFIG_DIR inside WSL guest shell for System default and keeps it for managed profiles', async () => {
    const { wslClaudeCommand } = await import('./claude-command-env')
    const systemCmd = wslClaudeCommand(
      '/home/dev/.claude',
      ['auth', 'login', '--claudeai'],
      undefined,
      null
    )
    expect(systemCmd).toContain(
      'unset ORCA_CLAUDE_INJECTED_CONFIG_DIR ORCA_CLAUDE_PROFILE_POINTER ORCA_CLAUDE_USER_CONFIG_DIR CLAUDE_CONFIG_DIR;'
    )
    expect(systemCmd).not.toContain("CLAUDE_CONFIG_DIR='/home/dev/.claude'")

    const managedCmd = wslClaudeCommand(
      '/home/dev/.orca/profile',
      ['auth', 'login', '--claudeai'],
      undefined
    )
    expect(managedCmd).toContain("CLAUDE_CONFIG_DIR='/home/dev/.orca/profile'")
    expect(managedCmd).not.toContain(' CLAUDE_CONFIG_DIR;')

    const { resolveWslSystemDefaultConfigDir } = await import('./claude-command-env')
    expect(resolveWslSystemDefaultConfigDir('Ubuntu', '/home/dev', '')).toEqual({
      linuxPath: '/home/dev/.claude',
      envConfigDir: null
    })
    expect(
      resolveWslSystemDefaultConfigDir('Ubuntu', '/home/dev', '/home/dev/claude-work ')
    ).toEqual({
      linuxPath: '/home/dev/claude-work ',
      envConfigDir: '/home/dev/claude-work '
    })
    expect(() => resolveWslSystemDefaultConfigDir('Ubuntu', '/home/dev', null)).toThrow(
      'could not read the shell environment'
    )
  })
})
