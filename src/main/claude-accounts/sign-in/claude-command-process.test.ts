import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { spawnProcess, resolveClaudeCommand } = vi.hoisted(() => ({
  spawnProcess:
    vi.fn<(options: { program: string; args: string[]; env: NodeJS.ProcessEnv }) => unknown>(),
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

import { rememberManagedAgentRelease } from '../../managed-agent-cli/managed-agent-cli-registry'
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
    vi.unstubAllEnvs()
    spawnProcess.mockReset()
  })

  it('reports a missing CLI when no install was resolved', async () => {
    await expect(runWindowsLogin('claude')).rejects.toThrow('Claude Code CLI not found.')
  })

  it('reports the exit code when a resolved install fails', async () => {
    await expect(runWindowsLogin('C:\\Tools\\claude.exe')).rejects.toThrow(
      'Claude command exited with code 1.'
    )
  })

  it('applies agentCommandOverride and allowlisted proxy env, strips auth overrides and global proxy aliases, and fails closed on invalid overrides', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-claude-login-override-'))
    const wrapper = join(dir, process.platform === 'win32' ? 'hicc.cmd' : 'hicc')
    writeFileSync(wrapper, '#!/bin/sh\n', { mode: 0o755 })
    try {
      vi.stubEnv('https_proxy', 'http://127.0.0.1:9999')
      vi.stubEnv('ALL_PROXY', 'http://127.0.0.1:9999')
      vi.stubEnv('ANTHROPIC_API_KEY', undefined)
      vi.stubEnv('ANTHROPIC_BASE_URL', undefined)
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined)
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn()
      })
      spawnProcess.mockImplementationOnce(() => {
        queueMicrotask(() => child.emit('close', 0))
        return child
      })

      await runClaudeCommandProcess(
        ['auth', 'status'],
        { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
        60_000,
        {
          networkProxySettings: {
            httpProxyUrl: 'http://127.0.0.1:8080',
            httpProxyBypassRules: 'corp.local'
          },
          agentCommandOverride: `"${wrapper}" run claude`,
          agentEnv: {
            HTTPS_PROXY: 'http://127.0.0.1:8787',
            ANTHROPIC_API_KEY: 'sk-gateway',
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:9000',
            CLAUDE_CODE_OAUTH_TOKEN: 'leaked-token',
            CLAUDE_CONFIG_DIR: '/should-not-hijack'
          }
        }
      )

      const call = spawnProcess.mock.calls[0]?.[0]
      expect(call).toBeDefined()
      if (process.platform !== 'win32') {
        expect(call?.program).toBe(wrapper)
        expect(call?.args).toEqual(['run', 'claude', 'auth', 'status'])
      }
      expect(call?.env.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
      expect(call?.env.https_proxy).toBeUndefined()
      expect(call?.env.ALL_PROXY).toBeUndefined()
      expect(call?.env.HTTP_PROXY).toBeUndefined()
      expect(call?.env.NO_PROXY).toBeUndefined()
      expect(call?.env.ANTHROPIC_API_KEY).toBeUndefined()
      expect(call?.env.ANTHROPIC_BASE_URL).toBeUndefined()
      expect(call?.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
      expect(call?.env.CLAUDE_CONFIG_DIR).toBe('/managed/claude-home')

      // Both shell-syntax and unrunnable Command overrides fail closed before spawning.
      for (const invalidOverride of [
        'ANTHROPIC_BASE_URL=http://127.0.0.1:9000 claude',
        `"${join(dir, 'missing-wrapper')}"`
      ]) {
        await expect(
          runClaudeCommandProcess(
            ['auth', 'status'],
            { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
            60_000,
            { agentCommandOverride: invalidOverride }
          )
        ).rejects.toThrow(/Settings -> Agents -> Claude Code -> Command/)
      }
      expect(spawnProcess).toHaveBeenCalledTimes(1)

      // Stock Claude lookup receives configured PATH, and Claude CLI option flags (e.g. --add-dir) are stripped before auth subcommands.
      const claudeBin = join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
      writeFileSync(claudeBin, '#!/bin/sh\n', { mode: 0o755 })
      spawnProcess.mockImplementationOnce(() => {
        const nextChild = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn()
        })
        queueMicrotask(() => nextChild.emit('close', 0))
        return nextChild
      })
      await runClaudeCommandProcess(
        ['auth', 'status'],
        { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
        60_000,
        { agentCommandOverride: `"${claudeBin}" --add-dir ~/shared` }
      )
      const strippedCall = spawnProcess.mock.calls[1]?.[0]
      if (process.platform !== 'win32') {
        expect(strippedCall?.program).toBe(claudeBin)
        expect(strippedCall?.args).toEqual(['auth', 'status'])
      }

      resolveClaudeCommand.mockReturnValueOnce('/custom/bin/claude')
      spawnProcess.mockImplementationOnce(() => {
        const nextChild = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn()
        })
        queueMicrotask(() => nextChild.emit('close', 0))
        return nextChild
      })
      await runClaudeCommandProcess(
        ['auth', 'status'],
        { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
        60_000,
        { agentEnv: { PATH: '/custom/bin' } }
      )
      expect(resolveClaudeCommand).toHaveBeenCalledWith({ pathEnv: '/custom/bin' })

      // Aborted signal cancels before spawning an override.
      const aborted = new AbortController()
      aborted.abort()
      await expect(
        runClaudeCommandProcess(
          ['auth', 'status'],
          { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
          60_000,
          { agentCommandOverride: `"${wrapper}" run claude`, signal: aborted.signal }
        )
      ).rejects.toThrow('Claude sign-in was cancelled.')
      expect(spawnProcess).toHaveBeenCalledTimes(3)

      // WSL sign-in honors runnable Linux overrides + explicit agentEnv proxy, keeps Windows networkProxySettings out of WSL, and rejects Windows overrides.
      spawnProcess.mockImplementationOnce(() => {
        const nextChild = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn()
        })
        queueMicrotask(() => nextChild.emit('close', 0))
        return nextChild
      })
      await runClaudeCommandProcess(
        ['auth', 'login'],
        { windowsPath: 'C:\\config', linuxPath: '/home/u/.claude-b', wslDistro: 'Ubuntu' },
        60_000,
        {
          networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:7890' },
          agentCommandOverride: 'hicc --config ~/.hicc/work.toml run claude --add-dir ~/shared',
          agentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787' }
        }
      )
      const wslCall = spawnProcess.mock.calls[3]?.[0]
      const wslCommand = (wslCall?.args.join(' ') ?? '').replaceAll("'\\''", "'")
      expect(wslCommand).toContain(
        "'hicc' '--config' \"$HOME\"/'.hicc/work.toml' 'run' 'claude' 'auth' 'login'"
      )
      expect(wslCommand).toContain("HTTPS_PROXY='http://127.0.0.1:8787'")
      expect(wslCommand).not.toContain('127.0.0.1:7890')

      spawnProcess.mockImplementationOnce(() => {
        const nextChild = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn()
        })
        queueMicrotask(() => nextChild.emit('close', 0))
        return nextChild
      })
      await runClaudeCommandProcess(
        ['auth', 'login'],
        { windowsPath: 'C:\\config', linuxPath: '/home/u/.claude-b', wslDistro: 'Ubuntu' },
        60_000,
        { networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:7890' } }
      )
      const wslNoAgentEnvCommand = (
        spawnProcess.mock.calls[4]?.[0]?.args.join(' ') ?? ''
      ).replaceAll("'\\''", "'")
      expect(wslNoAgentEnvCommand).not.toContain('127.0.0.1:7890')
      expect(wslNoAgentEnvCommand).not.toContain('HTTPS_PROXY=')
      await expect(
        runClaudeCommandProcess(
          ['auth', 'login'],
          { windowsPath: 'C:\\config', linuxPath: '/home/u/.claude-b', wslDistro: 'Ubuntu' },
          60_000,
          { agentCommandOverride: 'C:\\Tools\\hicc.exe run claude' }
        )
      ).rejects.toThrow(/Settings -> Agents -> Claude Code -> Command/)

      // Managed Claude fallback dir lets `claude ...` overrides resolve and lets wrappers find managed Claude on PATH.
      const managedDir = mkdtempSync(join(tmpdir(), 'orca-managed-claude-'))
      const emptyPathDir = mkdtempSync(join(tmpdir(), 'orca-empty-path-'))
      const managedClaude = join(managedDir, process.platform === 'win32' ? 'claude.exe' : 'claude')
      writeFileSync(managedClaude, '#!/bin/sh\n', { mode: 0o755 })
      rememberManagedAgentRelease('claude', managedDir)
      try {
        spawnProcess.mockImplementationOnce(() => {
          const nextChild = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            kill: vi.fn()
          })
          queueMicrotask(() => nextChild.emit('close', 0))
          return nextChild
        })
        await runClaudeCommandProcess(
          ['auth', 'status'],
          { windowsPath: '/managed/claude-home', linuxPath: null, wslDistro: null },
          60_000,
          {
            agentCommandOverride: 'claude --dangerously-skip-permissions',
            agentEnv: { PATH: emptyPathDir }
          }
        )
        const managedCall = spawnProcess.mock.calls[5]?.[0]
        if (process.platform !== 'win32') {
          expect(managedCall?.program).toBe(managedClaude)
          expect(managedCall?.args).toEqual(['auth', 'status'])
        }
        expect(managedCall?.env.PATH ?? managedCall?.env.Path).toContain(managedDir)
      } finally {
        rememberManagedAgentRelease('claude', null)
        rmSync(managedDir, { recursive: true, force: true })
        rmSync(emptyPathDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
