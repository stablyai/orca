import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ClaudeAccountSelection } from '../selection/claude-account-selection'
import { readClaudeFolderLoginAsync } from './claude-account-folder'
import { ClaudeAccountRegistration } from './claude-account-registration'

const { spawnProcess, resolveClaudeCommand, readExitCode } = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  resolveClaudeCommand: vi.fn(),
  readExitCode: vi.fn<() => Promise<number | null>>()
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

  it('reports a missing CLI when no install was resolved', async () => {
    await expect(runWindowsLogin('claude')).rejects.toThrow('Claude Code CLI not found.')
  })

  it('reports the exit code when a resolved install fails', async () => {
    await expect(runWindowsLogin('C:\\Tools\\claude.exe')).rejects.toThrow(
      'Claude command exited with code 1.'
    )
  })

  it('rejects with the closed-early message and logs raw ENOENT when the console closes without credentials', async () => {
    const configDir = createTempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', { configPath: configDir, relayExitCode: null })
    ).rejects.toThrow(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)

    expect(warn).toHaveBeenCalledWith(
      '[claude-accounts] Claude sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )
  })

  it('succeeds when the console closes after valid credentials were written', async () => {
    const configDir = createTempDir()

    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: configDir,
        relayExitCode: null,
        onSpawn: (child) => {
          writeFileSync(
            join(configDir, '.claude.json'),
            JSON.stringify({ oauthAccount: { emailAddress: 'alice@example.test' } })
          )
          child.emit('exit', 0)
        }
      })
    ).resolves.toBe('')
  })

  it('rejects reauthentication when the console closes without changing auth state or credentials', async () => {
    const configDir = createTempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(
      join(configDir, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'alice@example.test' }, numStartups: 1 })
    )

    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: configDir,
        relayExitCode: null,
        onSpawn: (child) => {
          // Non-auth metadata churn alone does not prove sign-in completed.
          writeFileSync(
            join(configDir, '.claude.json'),
            JSON.stringify({ oauthAccount: { emailAddress: 'alice@example.test' }, numStartups: 2 })
          )
          child.emit('exit', 0)
        }
      })
    ).rejects.toThrow(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)

    expect(warn).toHaveBeenCalledWith(
      '[claude-accounts] Claude sign-in ended without valid credentials:',
      'unchanged-credentials'
    )
  })

  it('succeeds on reauthentication when updated credentials are written before close', async () => {
    const configDir = createTempDir()
    writeFileSync(
      join(configDir, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'alice@example.test' } })
    )
    writeFileSync(join(configDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"old"}}')

    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: configDir,
        relayExitCode: null,
        onSpawn: (child) => {
          writeFileSync(
            join(configDir, '.credentials.json'),
            '{"claudeAiOauth":{"accessToken":"fresh"}}'
          )
          child.emit('exit', 0)
        }
      })
    ).resolves.toBe('')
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
              writeFileSync(
                stateFile,
                JSON.stringify({ oauthAccount: { emailAddress: 'locked@example.test' } })
              )
              chmodSync(stateFile, 0o000)
              child.emit('exit', 0)
            }
          })
        ).resolves.toBe('')
        chmodSync(stateFile, 0o600)
        // A transient read failure during exit verification must not poison finish()'s cache read.
        expect((await readClaudeFolderLoginAsync(stateFile))?.email).toBe('locked@example.test')
      } finally {
        if (existsSync(stateFile)) {
          chmodSync(stateFile, 0o600)
        }
      }
    }
  )

  it('saves no account when closed early and succeeds when retried', async () => {
    const root = createTempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let settings: GlobalSettings = getDefaultSettings('/tmp')
    const removedIds: string[] = []
    const folderFor = (accountId: string) => join(root, accountId, 'home')
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settings = { ...settings, ...patch }
      }
    }
    const rateLimits = {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    }
    const runtimeAuth = {
      router: {
        accountHome: folderFor,
        userConfigDir: () => join(root, 'personal'),
        systemDefaultHome: () => join(root, 'personal'),
        copiedLoginIntoSystemDefault: () => false,
        coveredBySystemDefault: () => false
      },
      prepareAccountFolder: async (accountId: string) => {
        const dir = folderFor(accountId)
        mkdirSync(dir, { recursive: true })
        return { configDir: dir, readPath: dir }
      },
      removeAccountFolder: async (accountId: string) => {
        removedIds.push(accountId)
        rmSync(folderFor(accountId), { recursive: true, force: true })
      },
      syncForCurrentSelection: vi.fn(async () => {}),
      publishAll: vi.fn(async () => {})
    }
    const selection = new ClaudeAccountSelection(store, rateLimits, runtimeAuth)
    const registration = new ClaudeAccountRegistration({
      store,
      rateLimits,
      runtimeAuth,
      selection
    })

    await expect(
      registration.signIn({ runtime: 'host' }, async (folder) => {
        await runWindowsLogin('C:\\Tools\\claude.exe', {
          configPath: folder.windowsPath,
          relayExitCode: null
        })
      })
    ).rejects.toThrow(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)

    expect(settings.claudeManagedAccounts).toEqual([])
    expect(removedIds).toHaveLength(1)
    expect(existsSync(folderFor(removedIds[0]!))).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      '[claude-accounts] Claude sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )

    // Restore host platform before finish() resolves POSIX state-file paths on Linux test runners.
    const next = await registration.signIn({ runtime: 'host' }, async (folder) => {
      await runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: folder.windowsPath,
        relayExitCode: null,
        onSpawn: (child) => {
          writeFileSync(
            join(folder.windowsPath, '.claude.json'),
            JSON.stringify({ oauthAccount: { emailAddress: 'retry@example.test' } })
          )
          child.emit('exit', 0)
        }
      })
      Object.defineProperty(process, 'platform', platform)
    })

    expect(next.accounts).toHaveLength(1)
    expect(next.accounts[0]?.email).toBe('retry@example.test')
  })
})
