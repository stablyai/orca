import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '#shared/agent-accounts/claude/claude-sign-in-link'
import { readClaudeFolderLoginAsync } from './claude-account-folder'

const { spawnProcess, resolveClaudeCommand, readExitCode, resolveLoginShellEnvironment } =
  vi.hoisted(() => ({
    spawnProcess: vi.fn(),
    resolveClaudeCommand: vi.fn(),
    readExitCode: vi.fn<() => Promise<number | null>>(),
    resolveLoginShellEnvironment: vi.fn<() => Promise<NodeJS.ProcessEnv>>()
  }))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommand }))
vi.mock('../../shell-environment/login-shell-environment', () => ({ resolveLoginShellEnvironment }))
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
    relayExitCode?: number | null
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

function createPipedChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter()
  })
}

function runMacLogin(): Promise<string> {
  return runClaudeCommandProcess(
    ['auth', 'login', '--claudeai'],
    { windowsPath: '/config', linuxPath: null, wslDistro: null },
    60_000
  )
}

describe('runClaudeCommandProcess macOS and Linux host sign-in', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    resolveClaudeCommand.mockReturnValue('claude')
    resolveLoginShellEnvironment.mockResolvedValue({})
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.restoreAllMocks()
  })

  it('says the CLI was not found when bare claude cannot be spawned', async () => {
    spawnProcess.mockImplementationOnce(() => {
      const child = createPipedChild()
      const error = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
      queueMicrotask(() => child.emit('error', error))
      return child
    })

    await expect(runMacLogin()).rejects.toThrow(CLAUDE_CLI_NOT_FOUND_MESSAGE)
  })

  it('passes login shell variables without their Claude logins, under Orca settings', async () => {
    resolveLoginShellEnvironment.mockResolvedValue({
      PROFILE_ONLY_VARIABLE: 'from-profile',
      CLAUDE_CODE_OAUTH_TOKEN: 'profile-token',
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'profile-refresh-token',
      ANTHROPIC_API_KEY: 'profile-api-key',
      CLAUDE_CONFIG_DIR: '/profile/claude'
    })
    spawnProcess.mockImplementationOnce(() => {
      const child = createPipedChild()
      queueMicrotask(() => child.emit('close', 0))
      return child
    })

    await runMacLogin()

    const { env } = spawnProcess.mock.lastCall![0]
    expect(env).toMatchObject({
      PROFILE_ONLY_VARIABLE: 'from-profile',
      CLAUDE_CONFIG_DIR: '/config'
    })
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_REFRESH_TOKEN')
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY')
  })

  it('reports the stderr reason of a failed sign-in without URL queries or tokens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    spawnProcess.mockImplementationOnce(() => {
      const child = createPipedChild()
      queueMicrotask(() => {
        child.stdout.emit(
          'data',
          Buffer.from('Visit: https://claude.ai/oauth/authorize?state=prompt-state\n')
        )
        child.stderr.emit(
          'data',
          Buffer.from(
            "Couldn't log in: https://claude.ai/oauth/token?code=secret-code via http://localhost:1/callback#code=secret-frag refused sk-ant-oat01-secret_value\n"
          )
        )
        child.emit('close', 1)
      })
      return child
    })
    const message =
      "Claude command failed: Couldn't log in: https://claude.ai/oauth/token?… via http://localhost:1/callback#… refused [redacted]"

    await expect(runMacLogin()).rejects.toHaveProperty('message', message)
    expect(warn.mock.calls).toEqual([
      ['[claude-accounts] Claude sign-in command failed:', `exit 1: ${message}`]
    ])
  })

  it('drops a sign-in URL that the output limit cuts inside its query', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const query = 'state=split-secret\n'
    const reason = "\nCouldn't log in: refused\n"
    // The last 4,000 characters start at `state=`, past the scheme that redaction looks for.
    const padding = '. '.repeat(2_000).slice(0, 4_000 - query.length - reason.length)
    spawnProcess.mockImplementationOnce(() => {
      const child = createPipedChild()
      queueMicrotask(() => {
        child.stderr.emit(
          'data',
          Buffer.from(`Visit: https://claude.ai/oauth/authorize?${query}${padding}${reason}`)
        )
        child.emit('close', 1)
      })
      return child
    })

    const failure: Error = await runMacLogin().then(
      () => new Error('sign-in succeeded'),
      (error: Error) => error
    )

    expect(failure.message).toContain("Couldn't log in: refused")
    expect(failure.message).not.toContain('split-secret')
    expect(warn.mock.calls).toEqual([
      ['[claude-accounts] Claude sign-in command failed:', `exit 1: ${failure.message}`]
    ])
  })
})
