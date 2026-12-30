import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '#shared/agent-accounts/claude/claude-sign-in-link'
import { readClaudeFolderLoginAsync } from './claude-account-folder'

const { spawnProcess, resolveClaudeCommand, readExitCode } = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  resolveClaudeCommand: vi.fn(),
  readExitCode: vi.fn<() => Promise<number | null | 'cli_missing' | 'cli_unrunnable'>>()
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
    readExitCode
  })
}))

import { signInReason } from '../../telemetry/sign-in-failure'
import { runClaudeCommandProcess } from './claude-command-process'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const roots: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-command-process-'))
  roots.push(dir)
  return dir
}

function runWindowsLogin(
  resolvedCommand: string,
  options: {
    configPath?: string
    relayExitCode?: number | null | 'cli_missing' | 'cli_unrunnable'
    onSpawn?: (child: EventEmitter) => void
  } = {}
): Promise<string> {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  resolveClaudeCommand.mockReturnValue(resolvedCommand)
  readExitCode.mockResolvedValue(options.relayExitCode === undefined ? 1 : options.relayExitCode)
  spawnProcess.mockImplementationOnce(() => {
    const child = new EventEmitter()
    queueMicrotask(() => {
      if (options.onSpawn) {
        options.onSpawn(child)
      } else {
        child.emit('exit', 0)
      }
    })
    return child
  })
  return runClaudeCommandProcess(
    ['auth', 'login'],
    { windowsPath: options.configPath ?? 'C:\\config', linuxPath: null, wslDistro: null },
    60_000
  )
}

describe('runClaudeCommandProcess Windows interactive login', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.restoreAllMocks()
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  })

  it.each([
    ['env: ‘claude’: No such file or directory', 127, 'cli_missing'],
    ['env: ‘node’: No such file or directory', 127, 'unknown'],
    ["Couldn't log in: proxy refused the connection", 1, 'network'],
    ['Proxy connection ended before receiving CONNECT response', 1, 'network']
  ])(
    'distinguishes missing commands from proxy failures during WSL login for %s',
    async (diagnostic, code, reason) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter()
      })
      spawnProcess.mockImplementationOnce(() => {
        queueMicrotask(() => {
          child.stderr.emit('data', Buffer.from(diagnostic))
          child.emit('close', code)
        })
        return child
      })
      const failure = await runClaudeCommandProcess(
        ['auth', 'login'],
        { windowsPath: createTempDir(), linuxPath: '/home/test', wslDistro: 'Ubuntu' },
        60000
      ).catch((error: unknown) => error)
      expect(signInReason(failure)).toBe(reason)
    }
  )

  it('distinguishes launch failures from a real exit 1 with the same user message', async () => {
    for (const [relayExitCode, reason] of [
      ['cli_missing', 'cli_missing'],
      ['cli_unrunnable', 'cli_unrunnable'],
      [1, 'process_exit']
    ] as const) {
      const failure = await runWindowsLogin('claude', {
        relayExitCode,
        configPath: createTempDir()
      }).catch((error: unknown) => error)
      expect(failure).toMatchObject({ message: CLAUDE_CLI_NOT_FOUND_MESSAGE })
      expect(signInReason(failure)).toBe(reason)
    }
  })

  it('rejects reauthentication when the console closes without changing auth state or credentials', async () => {
    const configDir = createTempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stateFile = join(configDir, '.claude.json')
    writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"a@e.test"},"numStartups":1}')
    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: configDir,
        relayExitCode: null,
        onSpawn: (child) => {
          writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"a@e.test"},"numStartups":2}')
          child.emit('exit', 0)
        }
      })
    ).rejects.toThrow(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
    expect(warn).toHaveBeenCalledWith(
      '[claude-accounts] Claude sign-in ended without valid credentials:',
      'unchanged-credentials'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'does not reject or poison the login cache when .claude.json is transiently unreadable',
    async () => {
      const configDir = createTempDir()
      const stateFile = join(configDir, '.claude.json')
      try {
        await expect(
          runWindowsLogin('C:\\Tools\\claude.exe', {
            configPath: configDir,
            relayExitCode: null,
            onSpawn: (child) => {
              writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"locked@example.test"}}')
              chmodSync(stateFile, 0o000)
              child.emit('exit', 0)
            }
          })
        ).resolves.toBe('')
        chmodSync(stateFile, 0o600)
        expect((await readClaudeFolderLoginAsync(stateFile))?.email).toBe('locked@example.test')
      } finally {
        if (existsSync(stateFile)) {
          chmodSync(stateFile, 0o600)
        }
      }
    }
  )
})

describe('runClaudeCommandProcess macOS and Linux start failure', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
  })

  it('says the CLI was not found when bare claude cannot be spawned', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    resolveClaudeCommand.mockReturnValue('claude')
    spawnProcess.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter()
      })
      const error = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
      queueMicrotask(() => child.emit('error', error))
      return child
    })

    await expect(
      runClaudeCommandProcess(
        ['auth', 'login', '--claudeai'],
        { windowsPath: '/config', linuxPath: null, wslDistro: null },
        60_000
      )
    ).rejects.toThrow(CLAUDE_CLI_NOT_FOUND_MESSAGE)
  })
})
